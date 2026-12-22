import { afterEach, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom();
vi.mock('$app/environment', () => ({ browser: true }));
vi.mock('$lib/apis/prompts', () => ({
	getPrompts: vi.fn(async () => [
		{
			command: '/report',
			name: 'Weekly report',
			content: '周报',
			data: { dispatch: 'codex', files: ['f1'] },
			attachments: [{ id: 'f1', name: 'template.md', original: 'template.md', mime: 'text/markdown' }],
			missing_file_count: 0
		}
	])
}));

const { tick } = await import('svelte');
const { writable } = await import('svelte/store');
const { default: Prompts } = await import('./Prompts.svelte');

let app: InstanceType<typeof Prompts>;
let target: HTMLDivElement;
const onSelect = vi.fn();
const settle = async () => {
	await tick();
	await new Promise((resolve) => setTimeout(resolve, 250));
	await tick();
};
const mount = async (query: string, hermesQuery: string | null) => {
	target = document.createElement('div');
	document.body.appendChild(target);
	app = new Prompts({
		target,
		props: { query, hermesQuery, onSelect },
		context: new Map([['i18n', writable({ t: (key: string) => key })]])
	});
	await settle();
};
const commands = () =>
	Array.from(target.querySelectorAll('[data-hermes-command]')).map((el) =>
		el.getAttribute('data-hermes-command')
	);

afterEach(() => {
	app?.$destroy();
	target?.remove();
	onSelect.mockClear();
});

describe('"/" menu with Hermes commands', () => {
	it('completes a command first and selects it with a trailing space', async () => {
		await mount('r', 'r');
		expect(commands()).toEqual(['/runs']);
		expect(target.textContent).toContain('Weekly report');
		app.select();
		expect(onSelect).toHaveBeenCalledWith({
			type: 'prompt',
			data: expect.objectContaining({ command: '/runs', content: '/runs ' })
		});
		// Past the commands the keyboard reaches the user's prompts.
		app.selectDown();
		app.select();
		expect(onSelect).toHaveBeenLastCalledWith({
			type: 'prompt',
			data: expect.objectContaining({
				command: '/report',
				data: { dispatch: 'codex', files: ['f1'] },
				attachments: [expect.objectContaining({ id: 'f1' })]
			})
		});
	});

	it('puts in the words of a quick command the page cannot send as one', async () => {
		await mount('worl', 'worl');
		expect(commands()).toEqual(['/world-image']);
		app.select();
		expect(onSelect).toHaveBeenCalledWith({
			type: 'prompt',
			data: expect.objectContaining({ content: '把当前结论生成图片：' })
		});
	});

	it('offers no runner: 谁来执行 picks those', async () => {
		await mount('off', 'off');
		expect(commands()).toEqual([]);
	});

	it('offers no commands mid-message or for other models', async () => {
		await mount('r', null);
		expect(commands()).toEqual([]);
		expect(target.textContent).toContain('Weekly report');
	});
});
