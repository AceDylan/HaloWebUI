import { describe, expect, it } from 'vitest';

import {
	describeBackgroundRun,
	runsLong,
	usualText,
	extractToolCallTokens,
	formatRunDuration,
	summarizeRunActivity
} from './run-activity';

const call = (name: string, result?: object) =>
	result
		? `<details type="tool_calls" done="true" id="h" name="${name}" arguments="{&quot;input&quot;: &quot;x&quot;}" result="${JSON.stringify(result).replace(/"/g, '&quot;')}">\n<summary>Tool Executed</summary>\n</details>`
		: `<details type="tool_calls" done="false" id="h" name="${name}" arguments="{}">\n<summary>Executing...</summary>\n</details>`;

describe('run activity summary', () => {
	it('counts steps by tool, time and failures', () => {
		const content = [
			call('terminal', { status: 'success', duration: 1 }),
			call('terminal', { status: 'error', duration: 1 }),
			call('read_file', { status: 'success', duration: 1 }),
			call('terminal', { status: 'success', duration: 1 }),
			call('browser_click', { status: 'success', duration: 1 }),
			call('patch'),
			'结论',
			'````html\n<div></div>\n````'
		].join('\n');
		const tokens = extractToolCallTokens(content);
		expect(tokens).toHaveLength(6);
		expect(summarizeRunActivity(tokens, 97)).toBe(
			'6 步 · 终端 3 · 读文件 1 · 浏览器 1 · 1 分 37 秒 · 1 个失败 · 1 个中断'
		);
	});

	it('is empty without tool calls', () => {
		expect(summarizeRunActivity(extractToolCallTokens('只有文字'))).toBe('');
	});

	it('formats durations in words', () => {
		expect(formatRunDuration(0.4)).toBe('');
		expect(formatRunDuration(42)).toBe('42 秒');
		expect(formatRunDuration(120)).toBe('2 分');
		expect(formatRunDuration(3725)).toBe('1 小时 2 分');
	});

	it('describes a background runner', () => {
		expect(describeBackgroundRun({ agent: 'reclaude', started_at: 1000, step: 198 }, 1000 + 12 * 60 + 5)).toBe(
			'reclaude · 已运行 12 分钟 · 第 198 步'
		);
		expect(describeBackgroundRun({ agent: 'codex', started_at: 0 }, 3 * 3600 + 120)).toBe('codex');
		expect(describeBackgroundRun({ agent: 'agy', started_at: 1000 }, 1030)).toBe('agy · 刚开始');
		expect(describeBackgroundRun({ agent: 'agy', started_at: 10 }, 10 + 3660)).toBe(
			'agy · 已运行 1 小时 1 分钟'
		);
	});

	it('says how long it usually takes, and when it is clearly longer', () => {
		const usual = { low: 480, high: 1210, long: 1500 };
		const at = (minutes: number) => describeBackgroundRun({ agent: 'codex', started_at: 1000, step: 9, usual }, 1000 + minutes * 60);
		expect(at(12)).toBe('codex · 已运行 12 分钟（平时 8 到 20 分钟） · 第 9 步');
		expect(at(25)).not.toContain('比平时久');
		expect(at(26)).toBe('codex · 已运行 26 分钟（比平时久，平时 8 到 20 分钟） · 第 9 步');
		expect(at(0)).toBe('codex · 刚开始（平时 8 到 20 分钟） · 第 9 步');
		expect(usualText({ low: 5, high: 40, long: 50 })).toBe('平时不到 1 分钟');
		expect(usualText({ low: 20, high: 70, long: 90 })).toBe('平时 1 分钟左右');
		expect(usualText({ low: 2000, high: 9000, long: 12000 })).toBe('平时 0.6 到 2.5 小时');
		expect([usualText(null), usualText(undefined)]).toEqual(['', '']);
		// a run of seconds is not long because it took twice as many
		expect(runsLong({ started_at: 1000, usual: { low: 5, high: 10, long: 12 } }, 1100)).toBe(false);
		expect(runsLong({ started_at: null, usual }, 99999)).toBe(false);
	});
});
