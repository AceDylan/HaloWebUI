import { afterEach, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom();
vi.mock('$app/environment', () => ({ browser: true }));
vi.mock('$lib/apis/prompts', () => ({
	getPrompts: vi.fn(async () => [{ command: '/offday', name: 'Day off', content: '请假条' }])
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
		await mount('off', 'off');
		expect(commands()).toEqual(['/officlaude', '/offiagy']);
		expect(target.textContent).toContain('Day off');
		app.select();
		expect(onSelect).toHaveBeenCalledWith({
			type: 'prompt',
			data: expect.objectContaining({ command: '/officlaude', content: '/officlaude ' })
		});
		// Past the commands the keyboard reaches the user's prompts.
		app.selectDown();
		app.selectDown();
		app.select();
		expect(onSelect).toHaveBeenLastCalledWith({
			type: 'prompt',
			data: expect.objectContaining({ command: '/offday' })
		});
	});

	it('offers no commands mid-message or for other models', async () => {
		await mount('off', null);
		expect(commands()).toEqual([]);
		expect(target.textContent).toContain('Day off');
	});
});
