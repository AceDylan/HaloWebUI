// Mounts the composer's 方式 picker (精答 / 讨论 / 协作 / 自动). It is offered with every model —
// before, asking another way meant one of four jumps to a workbench page that only prefilled the
// question — and shares `dispatch` with Hermes' 谁来执行, so it must not clear a runner by itself.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const waitFor = async <T>(probe: () => T | null | undefined | false, label: string) => {
	const started = Date.now();
	for (;;) {
		const value = probe();
		if (value) return value as T;
		if (Date.now() - started > 8000) throw new Error(`timed out waiting for ${label}`);
		await sleep(15);
	}
};

let app: any;
let target: any;

const PANEL = '[data-halo-mode-picker-panel]';
const panel = () => document.body.querySelector(PANEL) as any;
const choiceIds = () =>
	Array.from(panel().querySelectorAll('[data-halo-mode-choice]')).map((el: any) =>
		el.getAttribute('data-halo-mode-choice')
	);
const choice = (name: string) => panel().querySelector(`[data-halo-mode-choice="${name}"]`) as any;
const chip = () => target.querySelector('[data-halo-mode-picker]') as any;
const dispatch = () => app.$$.ctx[app.$$.props.options].dispatch;

const mount = async (
	props: Record<string, any> = {},
	{ teams = false, role = 'admin', models = [] as { id: string; original_id?: string }[] } = {}
) => {
	const { writable } = await import('svelte/store');
	const stores = await import('$lib/stores');
	stores.config.set({ features: { enable_agent_teams: teams } } as any);
	stores.user.set({ id: 'u1', role } as Parameters<typeof stores.user.set>[0]);
	stores.models.set(models as Parameters<typeof stores.models.set>[0]);
	stores.modelsStatus.set('ready');
	const { default: ModePicker } = await import('./ModePicker.svelte');
	target = document.createElement('div');
	document.body.appendChild(target);
	app = new ModePicker({
		target,
		props: {
			options: { dispatch: '', model: 'gpt-chat', provider: 'custom' },
			...props
		},
		context: new Map<string, any>([['i18n', writable({ t: (key: string) => key })]])
	});
	await sleep(5);
};
const open = async () => {
	(target.querySelector('[data-halo-mode-picker-button]') as any).click();
	return waitFor(panel, 'the 方式 panel');
};

afterEach(() => {
	app?.$destroy();
	target?.remove();
	panel()?.remove();
	app = null;
});

describe('ModePicker', () => {
	beforeEach(() => {
		(globalThis as any).localStorage.token = 'tok';
	});

	it('with any model: 直接, 精答 and 讨论, each mode with its 记录 page; no 自动', async () => {
		await mount();
		expect(chip().getAttribute('data-halo-mode-picker')).toBe('direct');
		expect(chip().textContent).toContain('方式');
		await open();
		expect(choiceIds()).toEqual(['direct', 'answer', 'discuss']);
		expect(choice('direct').getAttribute('aria-checked')).toBe('true');
		expect(choice('direct').textContent).toContain('当前模型回答');
		const records = Array.from(panel().querySelectorAll('[data-halo-mode-record]')).map(
			(el: any) => [el.getAttribute('data-halo-mode-record'), el.getAttribute('href')]
		);
		expect(records).toEqual([
			['answer', '/answer'],
			['discuss', '/discuss']
		]);
		const note = panel().querySelector('[data-halo-mode-picker-note]').textContent;
		expect(note).toContain('只对下一条消息生效，发出后回到「直接」');
		expect(note).toContain('结果发回这个对话');
	});

	it('offers 协作 when teams are on, and 自动 with Hermes', async () => {
		await mount({ hermes: true }, { teams: true });
		await open();
		expect(choiceIds()).toEqual(['direct', 'answer', 'discuss', 'team', 'auto']);
		expect(choice('direct').textContent).toContain('Hermes 回答');
		expect(choice('team').textContent).toContain('协作');
		expect(choice('auto').textContent).toContain('自动');
		expect(panel().querySelector('[data-halo-mode-record="team"]').getAttribute('href')).toBe(
			'/teams'
		);
		expect(panel().querySelector('[data-halo-mode-record="auto"]')).toBeFalsy();
	});

	it('offers 协作 to a member only with a Hermes model', async () => {
		await mount({}, { teams: true, role: 'user', models: [{ id: 'openai.gpt-chat' }] });
		await open();
		expect(choiceIds()).toEqual(['direct', 'answer', 'discuss']);
		app.$destroy();
		target.remove();
		panel()?.remove();

		await mount({}, {
			teams: true,
			role: 'user',
			models: [{ id: 'openai.gpt-chat' }, { id: 'hermes.hermes-agent', original_id: 'hermes-agent' }]
		});
		await open();
		expect(choiceIds()).toEqual(['direct', 'answer', 'discuss', 'team']);
	});

	it('picking a mode sets the dispatch, closes, and the chip says so with one tap to take it off', async () => {
		await mount({}, { teams: true });
		await open();
		choice('answer').click();
		await waitFor(() => !panel(), 'the panel to close');
		expect(dispatch()).toBe('answer');
		expect(chip().getAttribute('data-halo-mode-picker')).toBe('answer');
		expect(chip().textContent).toContain('精答');
		const clear = target.querySelector('[data-halo-mode-clear]') as any;
		expect(clear.getAttribute('aria-label')).toBe('取消精答，回到直接');
		clear.click();
		await waitFor(() => chip().getAttribute('data-halo-mode-picker') === 'direct', '直接 again');
		expect(dispatch()).toBe('');
		// the Hermes model picked for the chat is not the 方式's to change
		expect(app.$$.ctx[app.$$.props.options].model).toBe('gpt-chat');
	});

	it('a mode replaces a runner; 直接 leaves a runner where it is', async () => {
		await mount({ hermes: true, options: { dispatch: 'codex', model: '', provider: '' } });
		expect(chip().getAttribute('data-halo-mode-picker')).toBe('direct');
		await open();
		expect(choice('direct').getAttribute('aria-checked')).toBe('true');
		choice('direct').click();
		await waitFor(() => !panel(), 'the panel to close');
		expect(dispatch()).toBe('codex');
		await open();
		choice('discuss').click();
		await waitFor(() => !panel(), 'the panel to close');
		expect(dispatch()).toBe('discuss');
	});

	it('says why no mode can be used now, and keeps them off', async () => {
		await mount({ blockedReason: '并排多个模型时只能直接回答' });
		expect(
			(target.querySelector('[data-halo-mode-picker-button]') as any).getAttribute('title')
		).toBe('并排多个模型时只能直接回答');
		await open();
		expect(panel().querySelector('[data-halo-mode-picker-blocked]').textContent).toContain(
			'并排多个模型时只能直接回答'
		);
		expect(choice('answer').hasAttribute('disabled')).toBe(true);
		expect(choice('direct').hasAttribute('disabled')).toBe(false);
		choice('answer').click();
		await sleep(20);
		expect(dispatch()).toBe('');
	});

	it('closes on Escape', async () => {
		await mount();
		await open();
		const event = new (window as any).Event('keydown', { bubbles: true }) as any;
		event.key = 'Escape';
		window.dispatchEvent(event);
		await waitFor(() => !panel(), 'the panel to close');
	});

	it('on a phone, the panel takes the width of the screen', async () => {
		const win = window as any;
		const saved = { innerWidth: win.innerWidth, innerHeight: win.innerHeight };
		Object.assign(win, { innerWidth: 390, innerHeight: 800 });
		try {
			await mount();
			const button = target.querySelector('[data-halo-mode-picker-button]') as any;
			button.getBoundingClientRect = () => ({
				top: 700,
				bottom: 732,
				left: 120,
				right: 180,
				width: 60,
				height: 32
			});
			await open();
			await sleep(20);
			const style = panel().getAttribute('style') as string;
			expect(style).toContain('width: 374px;');
			expect(style).toContain('left: 8px;');
			expect(style).toContain('transform: translateY(-100%);');
		} finally {
			Object.assign(win, saved);
		}
	});

	it('协作 says that it releases when done, and keeps the last choice', async () => {
		window.localStorage.removeItem('halo.team.delivery.u1');
		await mount({}, { teams: true });
		await open();
		choice('team').click();
		await sleep(10);
		const delivery = () => target.querySelector('[data-halo-team-delivery]') as HTMLElement;
		expect(delivery().textContent).toContain('自动发布');
		const options = () => app.$$.ctx[app.$$.props.options];
		expect(options()).toMatchObject({ dispatch: 'team', delivery: 'auto' });
		const select = delivery().querySelector('select') as HTMLSelectElement;
		expect(Array.from(select.querySelectorAll('option')).map((o) => o.textContent)).toEqual(['做完自动发布', '我来发布', '只分析']);
		select.value = 'manual';
		select.dispatchEvent(new Event('change'));
		await sleep(10);
		expect(options().delivery).toBe('manual');
		expect(delivery().getAttribute('data-halo-team-delivery')).toBe('manual');
		// another way carries none of it; 协作 again: as last time
		(target.querySelector('[data-halo-mode-clear]') as HTMLButtonElement).click();
		await sleep(10);
		expect(options().delivery).toBeUndefined();
		await open();
		choice('team').click();
		await sleep(10);
		expect(options()).toMatchObject({ dispatch: 'team', delivery: 'manual' });
	});
});
