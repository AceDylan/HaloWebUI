/** What a play remembers of the last few things it was played on (the marks on a team's files, what
 * one wants to check in a film…): on this device at once, and in the save, so that it is there on the
 * next one too. Newest first; the save holds as many as fit into one of its texts. */
import { get } from 'svelte/store';
import type { OrbitSave } from '$lib/apis/hermes';
import { change, docOf, save, saveOpen, write } from './save';

const ROOM = 5600;
type Rows<T> = Record<string, T>;

export function parseRows<T>(text: string | null | undefined): Rows<T> {
	try {
		const found = JSON.parse(text || '{}');
		return found && typeof found === 'object' && !Array.isArray(found) ? found : {};
	} catch {
		return {};
	}
}

/** The newest of them that fit, as text. */
export function packRows<T>(rows: Array<[string, T]>, room = ROOM): string {
	let text = '';
	const put: Rows<T> = {};
	for (const [id, row] of rows) {
		put[id] = row;
		const next = JSON.stringify(put);
		if (next.length > room) break;
		text = next;
	}
	return text;
}

/** `doc`: its name in the save; `key`: on this device; `at`: when a row was touched, in ms. */
export function syncedRows<T>(doc: string, key: string, most: number, at: (row: T) => number) {
	return {
		read(): Rows<T> {
			const out = parseRows<T>(docOf(get(save), doc));
			let mine: Rows<T> = {};
			try {
				mine = parseRows<T>(localStorage.getItem(key));
			} catch {
				// Private mode: the save's alone.
			}
			for (const [id, row] of Object.entries(mine)) if (!out[id] || (at(row) || 0) >= (at(out[id]) || 0)) out[id] = row;
			return out;
		},
		/** `into`: the save being edited, when this is called inside `change`. */
		write(rows: Rows<T>, into?: OrbitSave) {
			const kept = Object.entries(rows)
				.filter(([, row]) => row)
				.sort((a, b) => (at(b[1]) || 0) - (at(a[1]) || 0))
				.slice(0, most);
			try {
				localStorage.setItem(key, JSON.stringify(Object.fromEntries(kept)));
			} catch {
				// Full or private: the save still gets it.
			}
			const text = packRows(kept);
			if (into) {
				if (text !== docOf(into, doc)) write(into, doc, text);
			} else if (saveOpen() && text !== docOf(get(save), doc)) change((s) => write(s, doc, text));
		}
	};
}
