import { describe, expect, it } from 'vitest';
import { dropNote, emptyNotes, mergeNotes, putChanges, putNote, sameNotes, type VideoNotesState } from './video-notes-sync';

const row = (id: string, at: number, text: string, t: number) => ({ id, at, text, t });
const state = (rows: VideoNotesState['rows'], more: Partial<VideoNotesState> = {}): VideoNotesState => ({ ...emptyNotes(), rows, ...more });

describe('notes of one video on several devices', () => {
	// the same case as backend/open_webui/test/unit/test_video_notes.py
	it('come to the same in either order', () => {
		const phone = state([row('a', 3, '字幕错', 10), row('b', 9.1, '太快', 20)], { checked: { x: { ok: false, t: 5 } } });
		const desk = state([row('a', 3, '字幕错两处', 30), row('c', 1, '', 12)], { gone: { b: 25 }, checked: { x: { ok: true, t: 9 } } });
		const one = mergeNotes(phone, desk);
		expect(sameNotes(one, mergeNotes(desk, phone))).toBe(true);
		expect(one.rows.map((r) => [r.id, r.text])).toEqual([['c', ''], ['a', '字幕错两处']]);
		expect(one.gone).toEqual({ b: 25 });
		expect(one.checked).toEqual({ x: { ok: true, t: 9 } });
		expect(sameNotes(mergeNotes(one, phone), one)).toBe(true);
	});
	it('keep what came from elsewhere when a whole list is written back', () => {
		const before = [{ id: 'a', at: 1, text: '' }, { id: 'b', at: 2, text: '' }];
		const meanwhile = state([row('a', 1, '', 1), row('b', 2, '', 1), row('z', 5, '别处加的', 7)]);
		const next = putChanges(meanwhile, before, [{ id: 'a', at: 1, text: '太快' }], 50);
		expect(next.rows.map((r) => [r.id, r.text, r.t])).toEqual([['a', '太快', 50], ['z', '别处加的', 7]]);
		expect(next.gone).toEqual({ b: 50 });
	});
	it('a change is always the newest, even on a clock that runs behind', () => {
		const edited = putNote(state([row('a', 1, '旧', 1000)]), { id: 'a', at: 1, text: '新' }, 5);
		expect(edited.rows[0]).toEqual(row('a', 1, '新', 1001));
		const dropped = dropNote(edited, 'a', 5);
		expect(mergeNotes(edited, dropped).rows).toEqual([]);
		const again = putNote(dropped, { id: 'a', at: 1, text: '又有了' }, 5);
		expect(mergeNotes(dropped, again).rows.map((r) => r.text)).toEqual(['又有了']);
		expect(dropNote(again, 'nobody')).toBe(again);
	});
});
