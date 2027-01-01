import { describe, expect, it } from 'vitest';
import type { VideoFinding } from '$lib/apis/video-studio';
import { findingsOf, huntable, huntCoins, huntOf, huntRequest, pressedTwice, reasonsIn, shapeOf, toggleReason, versionUnclear } from './video-hunt';
import { findingsRequest } from './video-review-notes';

const finding = (at: number, end: number, more: Partial<VideoFinding> = {}): VideoFinding => ({ at, end, sure: true, text: `第 ${at} 秒`, version: '', ...more });
const mark = (at: number, text = '') => ({ id: `m${at}`, at, text });
const video = { name: '静夜思.mp4', fileId: 'f1' };

describe('找茬审片', () => {
	it('takes a press a little late, and hardly one that came before', () => {
		const list = [finding(10, 12)];
		const found = (at: number) => huntOf(list, [mark(at)]).both.length;
		expect([8.4, 8.5, 12, 15, 15.1].map(found)).toEqual([0, 1, 1, 1, 0]);
	});
	it('sorts what both found, what only one did, and counts each finding once', () => {
		const list = [finding(10, 12), finding(30, 30), finding(60, 61)];
		const hunt = huntOf(list, [mark(11), mark(13), mark(45, '太快')]);
		expect(hunt.both).toEqual([{ finding: list[0], marks: [mark(11), mark(13)] }]);
		expect(hunt.theirs).toEqual([list[1], list[2]]);
		expect(hunt.mine).toEqual([mark(45, '太快')]);
		expect(huntCoins(hunt)).toBe(75);
		expect(huntCoins({ ...hunt, both: Array(9).fill(hunt.both[0]) })).toBe(120);
		expect(pressedTwice([mark(11)], 11.9)).toBe(true);
		expect(pressedTwice([mark(11)], 12)).toBe(false);
	});
	it('holds a file against its own version, and says so when nobody can tell', () => {
		const list = [finding(5, 5, { version: '横版' }), finding(9, 9, { version: '竖版' })];
		expect(shapeOf({ name: 'a.mp4' }, 1080, 1920)).toBe('竖版');
		expect(shapeOf({ title: '静夜思 横版' }, 0, 0)).toBe('横版');
		expect(shapeOf({ name: 'a.mp4' })).toBe('');
		expect(findingsOf(list, '竖版')).toEqual({ own: [list[1]], elsewhere: [list[0]] });
		expect(findingsOf(list, '').own).toEqual(list);
		expect([versionUnclear(list, ''), versionUnclear(list, '竖版'), versionUnclear([list[0]], '')]).toEqual([true, false, false]);
		// one version only: it is this file's, whatever its shape
		expect(findingsOf([list[0]], '竖版').own).toEqual([list[0]]);
	});
	it('sends the findings as they always went, and what one saw oneself with them', () => {
		const list = [finding(10, 12), finding(30, 30)];
		const plain = list.map((one) => ({ finding: one, marks: [] }));
		expect(huntRequest(plain, [], video)).toBe(findingsRequest(list));
		const text = huntRequest([{ finding: list[0], marks: [mark(11, '字幕错')] }], [mark(45)], video);
		expect(text).toContain('- 0:10.0–0:12.0 第 10 秒（我也看到了：字幕错）');
		expect(text).toContain('- [ ] 视频「静夜思.mp4」 · 0:45.0（文件 f1）：这里不对，看一下前后几秒');
		expect(huntRequest([], [mark(45, '太快')], video)).toBe('- [ ] 视频「静夜思.mp4」 · 0:45.0（文件 f1）：太快');
	});
	it('puts a reason into the words and takes it out again, leaving the rest', () => {
		const text = toggleReason('人物少了一只手', '画面卡住');
		expect(text).toBe('画面卡住；人物少了一只手');
		expect(reasonsIn(text).map((r) => r.key)).toEqual(['still']);
		expect(toggleReason(text, '画面卡住')).toBe('人物少了一只手');
	});
	it('is played on a finished round that was reviewed and something was found in', () => {
		const review = { findings: [finding(1, 1)], checked: '', fileIds: ['f1'] };
		const task = (more: object) => ({ state: 'done', review, ...more }) as any; // eslint-disable-line @typescript-eslint/no-explicit-any
		expect([task({}), task({ state: 'running' }), task({ review: null }), task({ review: { ...review, findings: [] } }), null].map(huntable)).toEqual([true, false, false, false, false]);
	});
});
