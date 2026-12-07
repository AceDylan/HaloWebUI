import { describe, expect, it } from 'vitest';
import {
	HERMES_COMMANDS,
	completeHermesCommand,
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
		expect(searchHermesCommands('官方 Claude').map((c) => c.command)).toContain('/officlaude');
		expect(searchHermesCommands('额度').map((c) => c.command)).toEqual(['/ed']);
		expect(searchHermesCommands('nothing-like-this')).toEqual([]);
	});

	it('completes a prefix but not a command typed in full', () => {
		expect(completeHermesCommand('').length).toBe(HERMES_COMMANDS.length);
		expect(completeHermesCommand('off').map((c) => c.command)).toEqual(['/officlaude', '/offiagy']);
		expect(completeHermesCommand('ed')).toEqual([]);
		expect(completeHermesCommand('e').map((c) => c.command)).toEqual(['/ed']);
		expect(completeHermesCommand('w').map((c) => c.command)).toEqual(['/work']);
	});
});
