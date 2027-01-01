/** 蒙眼选: the names stay covered until one is picked. The order of a row, how it ended, and how
 * often each model was picked; shared by the image studio's 对比 and the answers of a discussion. */
import type { OrbitSave } from '$lib/apis/hermes';
import { mark, marked } from './perk';
import { hash, seeded, shuffle } from './rand';
import { add, num } from './save';

/** Where each of a row's `n` stands while covered: the same for the same row, whatever reloads. */
export const blindOrder = (row: string, n: number): number[] => shuffle([...Array(n).keys()], seeded(hash(`blind.${row}`)));

/** peek: the names were asked for before picking. tie / none: no winner. gone: the one picked was
 * deleted since. A number: the place picked,
 * as the row was sent (not as it was shown). */
export type BlindEnd = 'peek' | 'tie' | 'none' | 'gone' | number;

// ---- how a row ended, on this device: a picture row lives nowhere else ----
const KEY = 'halo.blind.ended.v1';
const KEPT = 30;

function read(): [string, BlindEnd][] {
	try {
		const rows = JSON.parse(localStorage.getItem(KEY) || '[]');
		return Array.isArray(rows) ? rows.filter((r) => Array.isArray(r) && typeof r[0] === 'string') : [];
	} catch {
		return [];
	}
}
export const blindEnded = (row: string): BlindEnd | null => read().find(([id]) => id === row)?.[1] ?? null;
export function endBlind(row: string, end: BlindEnd) {
	try {
		localStorage.setItem(KEY, JSON.stringify([...read().filter(([id]) => id !== row), [row, end]].slice(-KEPT)));
	} catch {
		// Full storage: a reload would cover the row once more.
	}
}

// ---- whose is picked how often ----
/** i: pictures of 对比, d: answers of a discussion */
export type TasteOf = 'i' | 'd';
const key = (of: TasteOf, model: string) => `taste.${of}.${hash(model).toString(36)}`;

export const tasteOf = (s: OrbitSave, of: TasteOf, model: string) => ({
	shown: num(s, `${key(of, model)}.p`),
	won: num(s, `${key(of, model)}.w`)
});

export const picked = (s: OrbitSave, row: string) => marked(s, 'pick', row);

/** To be used inside `change`: a row counts once. `won`: none when nothing was clearly the best. */
export function keepPick(s: OrbitSave, of: TasteOf, row: string, shown: string[], won?: string): boolean {
	if (picked(s, row)) return false;
	mark(s, 'pick', row);
	for (const model of new Set(shown)) add(s, `${key(of, model)}.p`);
	if (won) add(s, `${key(of, won)}.w`);
	return true;
}

/** Enough to say so: shown 8 times, picked more often than not by far, and well ahead of the next. */
export const FAVOURITE = { shown: 8, rate: 0.6, lead: 3 };
export const isFavourite = (shown: number, won: number, next: number) =>
	shown >= FAVOURITE.shown && won / shown > FAVOURITE.rate && won - next >= FAVOURITE.lead;

export function favourite(s: OrbitSave, of: TasteOf, model: string): boolean {
	const mine = `${key(of, model)}.w`;
	const next = Math.max(0, ...Object.entries(s.n).map(([k, n]) => (k !== mine && k.startsWith(`taste.${of}.`) && k.endsWith('.w') ? n : 0)));
	const { shown, won } = tasteOf(s, of, model);
	return isFavourite(shown, won, next);
}
