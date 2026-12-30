// 工具: the cards, the tools behind them, and a password handed to 阅后即焚.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/workspace/toolbox');

vi.mock('$app/environment', () => ({
	browser: true,
	dev: false,
	building: false,
	version: 'test'
}));
vi.mock('svelte-sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
const goto = vi.hoisted(() => vi.fn());
vi.mock('$app/navigation', () => ({ goto }));
// its report view pulls in the whole chat renderer; links.mount-test.ts covers it
vi.mock('$lib/components/links/LinkDigest.svelte', async () => ({
	default: (await import('$lib/components/common/Spinner.svelte')).default
}));

import { TOOLS } from '$lib/utils/toolbox/tools';
import { REGISTRY } from './registry';

let Toolbox: typeof import('./Toolbox.svelte').default;
let app: InstanceType<typeof Toolbox> | undefined;
beforeAll(async () => {
	Toolbox = (await import('./Toolbox.svelte')).default;
}, 60000);
afterEach(() => {
	app?.$destroy();
	document.body.innerHTML = '';
});

const until = async (check: () => unknown, ms = 15000) => {
	const end = Date.now() + ms;
	while (!check()) {
		if (Date.now() > end) throw new Error('timed out: ' + document.body.innerHTML.slice(0, 800));
		await new Promise((r) => setTimeout(r, 20));
	}
};
const open = (tool: string | null) => {
	app?.$destroy();
	document.body.innerHTML = '';
	app = new Toolbox({ target: document.body, props: { tool } });
};
const $ = <T extends Element = HTMLElement>(selector: string) =>
	document.querySelector(selector) as unknown as T;
const button = (label: string) =>
	Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === label)!;
const type = (selector: string, value: string) => {
	const field = $<HTMLInputElement>(selector);
	field.value = value;
	field.dispatchEvent(new Event('input', { bubbles: true }));
};

describe('工具', () => {
	it('lists every tool, and shows the cards for a name it does not know', () => {
		expect(Object.keys(REGISTRY)).toEqual(TOOLS.map((t) => t.key));
		for (const tool of [null, 'nothing']) {
			open(tool);
			expect(document.querySelectorAll('[data-tool-card]')).toHaveLength(12);
			expect($('h1').textContent).toBe('工具');
		}
		expect($('[data-tool-card="qr"]').getAttribute('href')).toBe('/workspace/toolbox?tool=qr');
	});

	it('opens each of them under its own name', async () => {
		for (const tool of TOOLS.slice(1)) {
			open(tool.key);
			await until(() => $('.lk-sheet'));
			expect($('h1').textContent).toBe(tool.label);
			expect($('a.workspace-chip').getAttribute('href')).toBe('/workspace/toolbox');
		}
	});

	it('hands a password to 阅后即焚 once', async () => {
		open('password');
		await until(() => $('[data-tool-password] [data-tool-output]'));
		expect($('[data-tool-output]').textContent).toHaveLength(16);
		button('PIN').click();
		await until(() => /^\d{6}$/.test($('[data-tool-output]').textContent!));
		button('随机').click();
		await until(() => $('[data-tool-output]').textContent!.length === 16);
		const made = $('[data-tool-output]').textContent!;
		button('发给别人').click();
		expect(goto).toHaveBeenCalledWith('/workspace/toolbox?tool=burn');
		open('burn');
		await until(() => $('[data-burn-composer] textarea'));
		expect($<HTMLTextAreaElement>('textarea').value).toBe(made);
		open('burn');
		await until(() => $('[data-burn-composer] textarea'));
		expect($<HTMLTextAreaElement>('textarea').value).toBe('');
	});

	it('works on what is typed: 文字整理, 歌词字幕, JSON', async () => {
		open('text');
		await until(() => $('textarea'));
		type('textarea', '## 标题\n**重点**');
		await until(() => $('[data-tool-output]')?.textContent === '标题\n重点');

		open('lyrics');
		await until(() => $('textarea'));
		type('textarea', '[00:01.00]唱');
		await until(() => $('pre')?.textContent?.includes('00:00:01,000 --> 00:00:06,000'));

		open('dev');
		await until(() => $('textarea'));
		type('textarea', '{"a":1,}');
		await until(() => $('[data-tool-dev]').textContent?.includes('多了一个逗号'));
		type('textarea', '{"id":1234567890123456789}');
		await until(() => $('[data-tool-output]')?.textContent?.includes('1234567890123456789'));
	});
});
