import { expect, it } from 'vitest';
import { appendRevisionLines, readReviewNotes, revisionLines } from './video-review-notes';

it('keeps distinct ids for legacy rows even after an older app appends to an edited collection', () => {
	const raw = JSON.stringify([
		{ id: 'legacy:1', at: 3.2, text: 'a' },
		{ at: 3.2, text: 'a' }
	]);
	const rows = readReviewNotes(raw);
	expect(new Set(rows.map((n) => n.id)).size).toBe(2);
	expect(rows).toEqual(readReviewNotes(raw));
	expect(readReviewNotes(JSON.stringify(rows))).toEqual(rows);
});
it('preserves explicitly selected identical notes and distinguishes multiline continuations from one-line notes', () => {
	const notes = readReviewNotes(
		JSON.stringify([
			{ at: 3.2, text: 'a\nb' },
			{ at: 3.2, text: 'a' },
			{ at: 3.2, text: 'a' }
		])
	);
	const entries = revisionLines(notes, { fileId: 'f', name: '样片' });
	const first = appendRevisionLines('标题', entries.slice(0, 1));
	const all = appendRevisionLines(first, entries);
	expect(all).toBe(first + '\n\n' + entries.slice(1).join('\n'));
	expect(appendRevisionLines(all, entries)).toBe(all);
});
