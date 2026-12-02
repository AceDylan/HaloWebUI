import { describe, expect, it } from 'vitest';
import { HANDOFF_TEXT_MAX } from '$lib/utils/handoff';
import { SCHEDULE_QUOTE_MAX, scheduleOutputDraft } from './schedule-handoff';

describe('scheduleOutputDraft', () => {
	it('quotes the output under the task name and when it was written', () => {
		const draft = scheduleOutputDraft({
			task: '晨报',
			when: '12 月 1 日 08:00',
			content: '# 今日要点\r\n\r\n- 一\n- 二'
		});
		expect(draft).toBe(
			'关于定时任务「晨报」（12 月 1 日 08:00）的这份产出：\n\n> # 今日要点\n>\n> - 一\n> - 二'
		);
	});

	it('cuts a long output at a line and says how much is quoted', () => {
		const line = '这是一行比较长的产出内容，用来把引用撑满。'.repeat(3);
		const content = Array.from({ length: 400 }, (_, i) => `${i} ${line}`).join('\n');
		const draft = scheduleOutputDraft({ task: '周报', when: '', content });
		expect(draft.length).toBeLessThanOrEqual(HANDOFF_TEXT_MAX);
		const quoted = draft
			.split('\n')
			.filter((l) => l.startsWith('>'))
			.map((l) => l.replace(/^> ?/, ''))
			.join('\n');
		expect(quoted.length).toBeLessThanOrEqual(SCHEDULE_QUOTE_MAX);
		// whole lines only
		expect(content.startsWith(quoted)).toBe(true);
		expect(content.charAt(quoted.length)).toBe('\n');
		expect(draft).toMatch(/（产出较长，这里只引用了前 \d+ 字，共 \d+ 字）$/);
	});

	it('stays within what a handoff keeps even when every line is short', () => {
		const content = Array.from({ length: 5000 }, () => 'x').join('\n');
		const draft = scheduleOutputDraft({ task: 't', when: '', content });
		expect(draft.length).toBeLessThanOrEqual(HANDOFF_TEXT_MAX);
		expect(draft).toContain('（产出较长');
	});

	it('says when the server itself sent only the start', () => {
		const draft = scheduleOutputDraft({ task: '', when: '', content: 'abc', truncated: true });
		expect(draft).toBe(
			'关于定时任务「定时任务」的这份产出：\n\n> abc\n\n（这份产出太长，服务器只给了前一部分）'
		);
	});
});
