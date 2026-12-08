import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import {
	WORK_USAGE,
	parseWorkCommand,
	workFileIds,
	type WorkCommand,
	type WorkFamily,
	type WorkPreset
} from './work-command';

describe('parseWorkCommand', () => {
	it('reads the goal and the runners named first', () => {
		expect(parseWorkCommand('/work 给 HaloWebUI 加按钮')).toEqual({
			goal: '给 HaloWebUI 加按钮',
			runnerPrefs: {}
		});
		expect(parseWorkCommand('/work cchclaude 给 HaloWebUI 加按钮')).toEqual({
			goal: '给 HaloWebUI 加按钮',
			runnerPrefs: { claude: 'cchclaude' }
		});
		expect(parseWorkCommand('/WORK：AnyClaude，修 bug')).toEqual({
			goal: '修 bug',
			runnerPrefs: { claude: 'anyclaude' }
		});
		expect(parseWorkCommand('/work agy reclaude 修 bug')?.runnerPrefs).toEqual({
			agy: 'agy',
			claude: 'reclaude'
		});
	});

	it('keeps one runner per family and words that are not runners', () => {
		expect(parseWorkCommand('/work cchclaude anyclaude 修')?.goal).toBe('anyclaude 修');
		expect(parseWorkCommand('/work hermes 修')).toEqual({ goal: 'hermes 修', runnerPrefs: {} });
		expect(parseWorkCommand('/work')).toEqual({ goal: '', runnerPrefs: {} });
	});

	it('parses one-shot deep and fast presets in any order with runners without false positives', () => {
		expect(parseWorkCommand('/work 深度 给 HaloWebUI 加按钮')).toEqual({
			goal: '给 HaloWebUI 加按钮',
			runnerPrefs: {},
			preset: 'deep'
		});
		expect(parseWorkCommand('/work 深度 cchclaude 给 HaloWebUI 加按钮')).toEqual({
			goal: '给 HaloWebUI 加按钮',
			runnerPrefs: { claude: 'cchclaude' },
			preset: 'deep'
		});
		expect(parseWorkCommand('/work cchclaude 快速：修个文案')).toEqual({
			goal: '修个文案',
			runnerPrefs: { claude: 'cchclaude' },
			preset: 'fast'
		});
		expect(parseWorkCommand('/work 深度优化一下接口')).toEqual({
			goal: '深度优化一下接口',
			runnerPrefs: {}
		});
		// 「精简」「完整」常作动词，不能被当成档位吞掉
		expect(parseWorkCommand('/work 精简 设置页代码')).toEqual({
			goal: '精简 设置页代码',
			runnerPrefs: {}
		});
		expect(parseWorkCommand('/work 完整 重写 README')).toEqual({
			goal: '完整 重写 README',
			runnerPrefs: {}
		});
	});

	it('is not a command otherwise', () => {
		expect(parseWorkCommand('/workspace 打开')).toBeNull();
		expect(parseWorkCommand('帮我 /work 一下')).toBeNull();
		expect(parseWorkCommand('')).toBeNull();
		expect(parseWorkCommand(null)).toBeNull();
	});

	it('leaves questions about /work to Hermes instead of starting a team', () => {
		for (const text of ['/work help', '/work 进度', '/work 快速 状态 3', '/work codex 详情', '/work ？']) {
			expect(parseWorkCommand(text)).toBeNull();
		}
		expect(parseWorkCommand('/work 进度条卡住了')).toEqual({ goal: '进度条卡住了', runnerPrefs: {} });
	});

	it('documents the read-only prefix in WORK_USAGE', () => {
		expect(WORK_USAGE).toContain('/work 只读 需求');
	});
});

type SharedWorkCase = {
	name: string;
	args: string;
	goal: string;
	prefs: Partial<Record<WorkFamily, string>>;
	preset: '' | WorkPreset;
};

const sharedWorkCases: SharedWorkCase[] = JSON.parse(
	readFileSync(
		new URL(
			'../../../integrations/hermes-plugin/halowebui-teams/tests/fixtures/work_command_cases.json',
			import.meta.url
		),
		'utf8'
	)
);

describe('shared /work cases', () => {
	it.each(sharedWorkCases)('$name', ({ args, goal, prefs, preset }) => {
		const expected: WorkCommand = preset
			? { goal, runnerPrefs: prefs, preset }
			: { goal, runnerPrefs: prefs };
		const parsed = parseWorkCommand(`/work ${args}`);
		expect(parsed).toEqual(expected);
		if (!preset) {
			expect(parsed && 'preset' in parsed).toBe(false);
		}
	});

	it('recognizes a preset after a newline directly following /work', () => {
		expect(parseWorkCommand('/work\n快速\n修一下登录')).toEqual({
			goal: '修一下登录',
			runnerPrefs: {},
			preset: 'fast'
		});
	});
});

describe('workFileIds', () => {
	it('keeps uploaded files only', () => {
		expect(
			workFileIds([
				{ id: 'f1', type: 'file' },
				{ id: 'i1', type: 'image' },
				{ type: 'image' },
				{ id: 'k1', type: 'collection' }
			])
		).toEqual(['f1', 'i1']);
	});
});
