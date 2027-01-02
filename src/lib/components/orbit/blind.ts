/** 蒙眼选: the names stay covered until one is picked. The order of a row, how it ended, and how
 * often each model was picked; shared by the image studio's 对比 and the answers of a discussion. */
import type { OrbitSave } from '$lib/apis/hermes';
import { mark, marked } from './perk';
import { hash, seeded, shuffle } from './rand';
import { add, docOf, num, write } from './save';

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
/** i: pictures of 对比, d: answers of a discussion, q.…: those of 真题擂台 by the kind of question */
export type TasteOf = 'i' | 'd' | `q.${string}`;
const key = (of: TasteOf, model: string) => `taste.${of}.${hash(model).toString(36)}`;

export const tasteOf = (s: OrbitSave, of: TasteOf, model: string) => ({
	shown: num(s, `${key(of, model)}.p`),
	won: num(s, `${key(of, model)}.w`)
});

export const picked = (s: OrbitSave, row: string) => marked(s, 'pick', row);

// The counters are by a short mark of the model; how each was called when it was last shown is kept
// in one text, so that the page of 我的眼光 can name them without asking anyone.
const NAMES = 'taste.names';
const NAMES_KEPT = 80;
const short = (model: string) => hash(model).toString(36);
function namesIn(s: OrbitSave): Record<string, string> {
	try {
		const kept: unknown = JSON.parse(docOf(s, NAMES) || '{}');
		return kept && typeof kept === 'object' && !Array.isArray(kept) ? (kept as Record<string, string>) : {};
	} catch {
		return {};
	}
}
export const shortOf = short;
export const nameOfModel = (s: OrbitSave, model: string) => namesIn(s)[short(model)] ?? '';
export function rememberNames(s: OrbitSave, names: ReadonlyMap<string, string>) {
	const kept = namesIn(s);
	const more = Object.fromEntries([...names].filter(([, name]) => name).map(([model, name]) => [short(model), name.slice(0, 48)]));
	if (Object.entries(more).every(([id, name]) => kept[id] === name)) return;
	write(s, NAMES, JSON.stringify(Object.fromEntries(Object.entries({ ...kept, ...more }).slice(-NAMES_KEPT))));
}

/** Everyone that was shown and is known by name, whom one picks most often first. */
export function tasteList(s: OrbitSave, of: TasteOf): { key: string; name: string; shown: number; won: number }[] {
	return Object.entries(namesIn(s))
		.map(([id, name]) => ({ key: id, name, shown: num(s, `taste.${of}.${id}.p`), won: num(s, `taste.${of}.${id}.w`) }))
		.filter((row) => row.shown > 0)
		.sort((a, b) => b.won / b.shown - a.won / a.shown || b.shown - a.shown || (a.key < b.key ? -1 : 1));
}

/** To be used inside `change`: a row counts once. `won`: none when nothing was clearly the best.
 * `names`: how each model is called on the page. */
export function keepPick(s: OrbitSave, of: TasteOf, row: string, shown: string[], won?: string, names?: ReadonlyMap<string, string>): boolean {
	if (picked(s, row)) return false;
	mark(s, 'pick', row);
	add(s, `blind.${of}`);
	if (names) rememberNames(s, names);
	countPick(s, of, shown, won);
	return true;
}
/** To be used inside `change`, where a row is known to be new. */
export function countPick(s: OrbitSave, of: TasteOf, shown: readonly string[], won?: string) {
	for (const model of new Set(shown)) add(s, `${key(of, model)}.p`);
	if (won) add(s, `${key(of, won)}.w`);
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

export interface BlindWinSummary {
	shown: number;
	won: number;
	rate: number;
	isFav: boolean;
}

/** Summarise a revealed winner's personal blind-test win rate & favourite badge. */
export function blindWinSummaryOf(s: OrbitSave, of: TasteOf, model: string): BlindWinSummary {
	const { shown, won } = tasteOf(s, of, model);
	return {
		shown,
		won,
		rate: shown ? Math.round((won / shown) * 100) : 0,
		isFav: favourite(s, of, model)
	};
}

/** One reply in 聊天蒙眼比: which message, which model, and the name to show once revealed. */
export interface BlindChoiceItem {
	id: string;
	model: string;
	label: string;
}
