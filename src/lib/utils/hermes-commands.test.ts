import { describe, expect, it } from 'vitest';
import {
	HERMES_COMMANDS,
	completeHermesCommand,
	hermesCommandText,
	insertPromptBody,
	searchHermesCommands
} from './hermes-commands';

describe('insertPromptBody', () => {
	it('puts a command in front of the typed text on the same line', () => {
		expect(insertPromptBody('', '/officlaude')).toBe('/officlaude ');
		expect(insertPromptBody('  修一下登录 ', '/officlaude\n')).toBe('/officlaude 修一下登录');
		expect(insertPromptBody(null, '/work 深度')).toBe('/work 深度 ');
	});

	it('replaces a command already at the start instead of stacking two', () => {
		expect(insertPromptBody('/codex 修一下登录', '/officlaude')).toBe('/officlaude 修一下登录');
		expect(insertPromptBody('/ed', '/runs')).toBe('/runs ');
		expect(insertPromptBody('/work 深度 重构存储层', '/work 快速')).toBe('/work 快速 重构存储层');
		expect(insertPromptBody('/work 深度优化接口', '/work 快速')).toBe('/work 快速 深度优化接口');
	});

	it('keeps a path at the start of the text', () => {
		expect(insertPromptBody('/root/app/x.txt 看看', '/codex')).toBe('/codex /root/app/x.txt 看看');
	});

	it('keeps other prompts on lines of their own above the text', () => {
		expect(insertPromptBody('', '请翻译成英文  ')).toBe('请翻译成英文\n');
		expect(insertPromptBody('你好', '请翻译成英文')).toBe('请翻译成英文\n你好');
		expect(insertPromptBody('你好', '/officlaude 按发布流程做\n要求：先写测试')).toBe(
			'/officlaude 按发布流程做\n要求：先写测试\n你好'
		);
		expect(insertPromptBody('x', '/root/a 是路径')).toBe('/root/a 是路径\nx');
	});
});

describe('Hermes command lists', () => {
	it('searches command names, labels and hints', () => {
		expect(searchHermesCommands('')).toHaveLength(HERMES_COMMANDS.length);
		expect(searchHermesCommands('/ED').map((c) => c.command)).toContain('/ed');
		expect(searchHermesCommands('信息图').map((c) => c.command)).toEqual(['/world-image']);
		// The runners are 谁来执行's.
		expect(searchHermesCommands('officlaude')).toEqual([]);
		expect(searchHermesCommands('快速').map((c) => c.command)).toEqual(['/work 快速']);
		expect(searchHermesCommands('额度').map((c) => c.command)).toEqual(['/ed']);
		expect(searchHermesCommands('nothing-like-this')).toEqual([]);
	});

	it('completes a prefix but not a command typed in full', () => {
		expect(completeHermesCommand('').length).toBe(HERMES_COMMANDS.length);
		expect(completeHermesCommand('off')).toEqual([]);
		expect(completeHermesCommand('ed')).toEqual([]);
		expect(completeHermesCommand('e').map((c) => c.command)).toEqual(['/ed']);
		expect(completeHermesCommand('S').map((c) => c.command)).toEqual(['/server']);
		expect(completeHermesCommand('w').map((c) => c.command)).toEqual([
			'/work 快速',
			'/work 深度',
			'/work',
			'/work 只读',
			'/world-image'
		]);
		// "/work" typed in full still offers its presets.
		expect(completeHermesCommand('work').map((c) => c.command)).toEqual([
			'/work 快速',
			'/work 深度',
			'/work 只读'
		]);
	});

	it('puts in the words of a quick command /v1/runs would not expand', () => {
		const [image] = searchHermesCommands('/world-image');
		expect(hermesCommandText(image)).toBe('把当前结论生成图片：');
		expect(hermesCommandText(searchHermesCommands('/runs')[0])).toBe('/runs');
		expect(insertPromptBody('重点画架构', hermesCommandText(image))).toBe(
			'把当前结论生成图片：\n重点画架构'
		);
	});
});
