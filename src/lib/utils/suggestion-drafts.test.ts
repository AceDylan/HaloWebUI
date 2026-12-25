import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	SUGGESTION_DRAFTS_KEEP,
	SUGGESTION_DRAFTS_KEY,
	clearSuggestionDraft,
	readSuggestionDraft,
	saveSuggestionDraft
} from './suggestion-drafts';

const storage = (blocked = false) => {
	const data = new Map<string, string>();
	return {
		data,
		get length() {
			return data.size;
		},
		key: (i: number) => [...data.keys()][i] ?? null,
		getItem: (k: string) => data.get(k) ?? null,
		setItem: (k: string, v: string) => {
			if (blocked) throw new Error('blocked');
			data.set(k, v);
		},
		removeItem: (k: string) => void data.delete(k)
	};
};

describe('suggestion drafts', () => {
	let store = storage();
	beforeEach(() => {
		vi.useFakeTimers();
		store = storage();
		vi.stubGlobal('localStorage', store);
	});
	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	it('keeps each run apart, adds up changes, and forgets a sent one', () => {
		saveSuggestionDraft('a', { ticks: [2] });
		saveSuggestionDraft('a', { note: '只改手机端' });
		saveSuggestionDraft('b', { doer: 'codex', open: false });
		expect(readSuggestionDraft('a')).toMatchObject({ ticks: [2], note: '只改手机端' });
		expect(readSuggestionDraft('b')).toMatchObject({ doer: 'codex', open: false });
		saveSuggestionDraft('b', { picks: [[0], [1, 2]], own: ['', '自己写'] });
		expect(readSuggestionDraft('b')).toMatchObject({ picks: [[0], [1, 2]], own: ['', '自己写'] });
		clearSuggestionDraft('a');
		expect(readSuggestionDraft('a')).toEqual({});
		expect(readSuggestionDraft('b').doer).toBe('codex');
		clearSuggestionDraft('b');
		expect(store.data.has(SUGGESTION_DRAFTS_KEY)).toBe(false);
	});

	it('drops old ones and what it cannot read', () => {
		saveSuggestionDraft('old', { note: 'x' });
		vi.advanceTimersByTime(15 * 24 * 3600 * 1000);
		expect(readSuggestionDraft('old')).toEqual({});
		for (let i = 0; i < SUGGESTION_DRAFTS_KEEP + 5; i++) {
			vi.advanceTimersByTime(1000);
			saveSuggestionDraft(`run-${i}`, { note: String(i) });
		}
		const kept = Object.keys(JSON.parse(store.data.get(SUGGESTION_DRAFTS_KEY)!));
		expect(kept).toHaveLength(SUGGESTION_DRAFTS_KEEP);
		expect(kept).not.toContain('run-0');
		store.data.set(
			SUGGESTION_DRAFTS_KEY,
			JSON.stringify({
				bad: 7,
				odd: { at: Date.now(), ticks: [1, 'x', 2.5], note: 3, doer: 'rm -rf', open: 'yes' }
			})
		);
		expect(readSuggestionDraft('bad')).toEqual({});
		expect(readSuggestionDraft('odd')).toEqual({ at: Date.now(), ticks: [1] });
		store.data.set(SUGGESTION_DRAFTS_KEY, '{broken');
		expect(readSuggestionDraft('odd')).toEqual({});
	});

	it('lasts as long as the page when the browser keeps nothing', () => {
		vi.stubGlobal('localStorage', storage(true));
		saveSuggestionDraft('a', { note: '还在' });
		expect(readSuggestionDraft('a').note).toBe('还在');
		clearSuggestionDraft('a');
		expect(readSuggestionDraft('a')).toEqual({});
	});
});
