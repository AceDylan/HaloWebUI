import { describe, expect, it } from 'vitest';
import { askedItems, stillWrong } from './video-asked';
import { findingsRequest, revisionLines, UNSAID } from './video-review-notes';
import { huntRequest } from './video-hunt';

const video = { name: '番茄「特别」版.mp4', fileId: 'f-1' };
const asked = (text: string) => ({ text, at: 1, fileIds: ['f-2'] });
const finding = { at: 12.5, end: 16, sure: true, text: '画面静止：3.5 秒没变', version: '竖版' };

describe('上次让它改的', () => {
	it('reads back the notes as they were sent, several lines included', () => {
		const rows = askedItems(asked(revisionLines([{ id: 'b', at: 75.3, text: '字幕错\n「番茄」写成了「蕃茄」' }, { id: 'a', at: 3, text: '' }], video).join('\n')));
		expect(rows.map(({ at, text }) => [at, text])).toEqual([[3, UNSAID], [75.3, '字幕错\n「番茄」写成了「蕃茄」']]);
		expect(stillWrong(rows[0])).toBe('上次没改好：还是不对');
		expect(stillWrong(rows[1])).toContain('上次没改好：字幕错\n');
	});
	it('reads the findings of 自动审片, with what was added to them', () => {
		const rows = askedItems(asked(findingsRequest([finding, { at: 62, end: 62, sure: false, text: '画面与旁白：对不上', version: '' }], '整体再快一点')));
		expect(rows.map(({ at, text }) => [at, text])).toEqual([[12.5, '竖版：画面静止：3.5 秒没变'], [62, '画面与旁白：对不上'], [null, '整体再快一点']]);
	});
	it('reads what 找茬审片 sends', () => {
		const rows = askedItems(asked(huntRequest([{ finding, marks: [{ id: 'm', at: 13, text: '画面卡住' }] }], [{ id: 'n', at: 40, text: '太快' }], video)));
		expect(rows.map(({ at, text }) => [at, text])).toEqual([[12.5, '竖版：画面静止：3.5 秒没变（我也看到了：画面卡住）'], [40, '太快']]);
	});
	it('takes words typed freely line by line, and keeps equal ones apart', () => {
		const rows = askedItems(asked('1. 开头太慢\n- 结尾再燃一点\n开头太慢\n'));
		expect(rows.map(({ at, text }) => [at, text])).toEqual([[null, '开头太慢'], [null, '结尾再燃一点'], [null, '开头太慢']]);
		expect(new Set(rows.map((row) => row.key)).size).toBe(3);
		expect(askedItems(null)).toEqual([]);
		expect(askedItems(asked('改成 16:9，片长 1:30')).map((row) => row.at)).toEqual([null]);
	});
});
