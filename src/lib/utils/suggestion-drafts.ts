/**
 * What was picked under a runner's report and not sent yet, by run: ticks, 补充要求, who does it,
 * the answers to its questions, and whether the list is open. Kept in this browser, so it is still there after a reload or a
 * closed tab; gone once the reply went out (MessageInput.svelte), after two weeks, or when KEEP
 * newer ones came. Without localStorage it lasts as long as the page does.
 */
import { readStored, removeStored, writeStored } from './storage';

export type SuggestionDraft = {
	ticks?: number[];
	note?: string;
	doer?: string;
	open?: boolean;
	/** The answers to the run's questions, per question: chosen options by index, own words. */
	picks?: number[][];
	own?: string[];
};

export const SUGGESTION_DRAFTS_KEY = 'halo.suggestion-drafts';
export const SUGGESTION_DRAFTS_KEEP = 30;
const MAX_AGE_MS = 14 * 24 * 3600 * 1000;
const NOTE_MAX = 2000;

type Stored = SuggestionDraft & { at: number };
// The last write, for a browser that would not keep it.
let unsaved: Record<string, Stored> | null = null;

const clean = (value: unknown): Stored | null => {
	const draft = value as Stored | null;
	if (!draft || typeof draft !== 'object' || typeof draft.at !== 'number') return null;
	return {
		at: draft.at,
		...(Array.isArray(draft.ticks)
			? { ticks: draft.ticks.filter((n) => Number.isInteger(n)) }
			: {}),
		...(typeof draft.note === 'string' ? { note: draft.note.slice(0, NOTE_MAX) } : {}),
		...(typeof draft.doer === 'string' && /^[a-z]{0,20}$/.test(draft.doer)
			? { doer: draft.doer }
			: {}),
		...(typeof draft.open === 'boolean' ? { open: draft.open } : {}),
		...(Array.isArray(draft.picks) && draft.picks.every(Array.isArray)
			? { picks: draft.picks.map((row) => row.filter((n) => Number.isInteger(n) && n >= 0)) }
			: {}),
		...(Array.isArray(draft.own)
			? { own: draft.own.map((words) => String(words ?? '').slice(0, NOTE_MAX)) }
			: {})
	};
};

// Read afresh each time: another tab may have written since.
const load = (): Record<string, Stored> => {
	if (unsaved) return unsaved;
	const raw = readStored(SUGGESTION_DRAFTS_KEY);
	if (raw === null) return {};
	try {
		const oldest = Date.now() - MAX_AGE_MS;
		return Object.fromEntries(
			Object.entries(JSON.parse(raw) ?? {})
				.map(([run, value]) => [run, clean(value)] as const)
				.filter((entry): entry is [string, Stored] => !!entry[1] && entry[1].at > oldest)
		);
	} catch {
		return {};
	}
};

const save = (drafts: Record<string, Stored>) => {
	const kept = Object.fromEntries(
		Object.entries(drafts)
			.sort(([, a], [, b]) => b.at - a.at)
			.slice(0, SUGGESTION_DRAFTS_KEEP)
	);
	if (!Object.keys(kept).length) {
		removeStored(SUGGESTION_DRAFTS_KEY);
		unsaved = null;
	} else {
		unsaved = writeStored(SUGGESTION_DRAFTS_KEY, JSON.stringify(kept)) ? null : kept;
	}
};

export const readSuggestionDraft = (run: string): SuggestionDraft => load()[run] ?? {};

export const saveSuggestionDraft = (run: string, change: SuggestionDraft) => {
	if (!run) return;
	const drafts = load();
	save({ ...drafts, [run]: { ...drafts[run], ...change, at: Date.now() } });
};

export const clearSuggestionDraft = (run: string) => {
	const { [run]: gone, ...rest } = load();
	if (gone) save(rest);
};
