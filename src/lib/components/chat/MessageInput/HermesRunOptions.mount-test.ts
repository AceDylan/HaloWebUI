// Mounts the composer's Hermes options against the model list the backend
// condenses from hermes' config. Regression guard for the picker offering the
// default model twice, and for the chat's own 思考强度: the Message Gateway default unless the
// chat picks one here (the backend records it so hermes' reasoning-sync plugin applies it).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');

vi.mock('$lib/apis/hermes', () => ({ getHermesModelOptions: vi.fn(), getHermesHealth: vi.fn() }));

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
let api: any;

const mount = async (
	options: Record<string, string> = {},
	continuation: any = null,
	buttonRect: { top: number; left: number; bottom: number } | null = null
) => {
	const { writable } = await import('svelte/store');
	const i18n = writable({ t: (key: string) => key });
	const { default: HermesRunOptions } = await import('./HermesRunOptions.svelte');
	target = document.createElement('div');
	document.body.appendChild(target);
	app = new HermesRunOptions({
		target,
		props: { options: { dispatch: '', model: '', provider: '', ...options }, continuation },
		context: new Map<string, any>([['i18n', i18n]])
	});
	const button = target.querySelector('button') as any;
	if (buttonRect) {
		button.getBoundingClientRect = () => ({
			...buttonRect,
			right: buttonRect.left + 90,
			width: 90,
			height: buttonRect.bottom - buttonRect.top
		});
	}
	button.click();
	return waitFor(
		() =>
			document.body.querySelectorAll('[data-halo-hermes-model] option').length > 1 &&
			(document.body.querySelector('[data-halo-hermes-options-panel]') as any),
		'the hermes model list'
	);
};

const optionTexts = () =>
	Array.from(document.body.querySelectorAll('[data-halo-hermes-model] option')).map((el: any) =>
		el.textContent.trim()
	);

beforeEach(() => {
	(globalThis as any).localStorage.token = 'tok';
});

afterEach(async () => {
	app?.$destroy();
	target?.remove();
	document.body.querySelector('[data-halo-hermes-options-panel]')?.remove();
	app = null;
	vi.clearAllMocks();
	// each test reads its own model list
	(await import('./HermesRunOptions.svelte')).forgetHermesModelOptions();
});

describe('HermesRunOptions', () => {
	beforeEach(async () => {
		api = await import('$lib/apis/hermes');
		api.getHermesHealth.mockResolvedValue('ok');
		api.getHermesModelOptions.mockResolvedValue({
			model: 'gpt-chat',
			provider: 'custom:relay',
			providers: [
				{ slug: 'custom:relay', name: 'relay', current: true, models: ['gpt-chat'] },
				{
					slug: 'custom:claude-chat',
					name: 'claude-chat',
					current: false,
					models: ['claude-chat']
				},
				{
					slug: 'custom:deepseek-chat',
					name: 'deepseek-chat',
					current: false,
					models: ['deepseek-chat']
				}
			]
		});
	});

	it('lights a red or amber dot with words when the gateway is down or degraded, nothing when ok', async () => {
		const { hermesHealth } = await import('$lib/stores/hermes-health');
		const chip = () => target.querySelector('[data-halo-hermes-options] > button') as HTMLElement;
		const dot = () => target.querySelector('[data-halo-hermes-health]') as HTMLElement | null;
		api.getHermesHealth.mockResolvedValue('down');
		await mount();
		await hermesHealth.check(true);
		await waitFor(() => dot()?.getAttribute('data-halo-hermes-health') === 'down', 'the red dot');
		expect(dot()!.getAttribute('class')).toContain('bg-red-500');
		expect(chip().getAttribute('title')).toContain('Hermes 网关暂时连不上');
		expect(chip().getAttribute('aria-label')).toContain('网关暂时连不上');

		api.getHermesHealth.mockResolvedValue('degraded');
		await hermesHealth.check(true);
		await waitFor(() => dot()?.getAttribute('data-halo-hermes-health') === 'degraded', 'amber');
		expect(dot()!.getAttribute('class')).toContain('bg-amber-500');
		expect(chip().getAttribute('title')).toContain('降级');

		api.getHermesHealth.mockResolvedValue('ok');
		await hermesHealth.check(true);
		await waitFor(() => !dot(), 'no dot');
		expect(chip().getAttribute('title')).toBeFalsy();
		expect(chip().getAttribute('aria-label')).toBe('Hermes options');
	});

	it('offers the default once and then the other configured models, flat', async () => {
		const panel: any = await mount();
		expect(optionTexts()).toEqual(['默认（gpt-chat）', 'claude-chat', 'deepseek-chat']);
		expect(panel.querySelectorAll('optgroup')).toHaveLength(0);
	});

	it('lets the chat pick its own thinking level, the default first', async () => {
		const panel: any = await mount();
		const select = panel.querySelector('[data-halo-hermes-effort]') as HTMLSelectElement;
		const levels = Array.from(select.querySelectorAll('option')).map((el) =>
			(el.textContent ?? '').trim()
		);
		expect(levels).toEqual(['默认', '关闭', '低', '中', '高', '超高', '最大']);

		select.value = 'low';
		select.dispatchEvent(new Event('change'));
		await waitFor(() => app.$$.ctx[app.$$.props.options].effort === 'low', 'low picked');
		// the model stays as it was
		expect(app.$$.ctx[app.$$.props.options].model).toBe('');

		select.value = '';
		select.dispatchEvent(new Event('change'));
		await waitFor(() => !('effort' in app.$$.ctx[app.$$.props.options]), 'back to the default');
	});

	it('says which thinking level every hermes request gets, and where an admin changes it', async () => {
		const { user } = await import('$lib/stores');
		api.getHermesModelOptions.mockResolvedValue({
			model: 'gpt-chat',
			provider: 'custom:relay',
			providers: [
				{ slug: 'custom:relay', name: 'relay', current: true, models: ['gpt-chat'] },
				{
					slug: 'custom:deepseek-chat',
					name: 'deepseek',
					current: false,
					models: ['deepseek-chat']
				}
			],
			reasoning_effort: 'high'
		});
		user.set({ role: 'admin' } as any);
		let panel: any = await mount();
		let note = panel.querySelector('[data-halo-hermes-effort-note]');
		expect(panel.querySelector('[data-halo-hermes-effort] option').textContent.trim()).toBe(
			'默认（高）'
		);
		expect(note.textContent).toContain('只改这个对话 · 改默认');
		expect(note.querySelector('a')?.getAttribute('href')).toBe('/settings/hermes');
		expect(
			panel.querySelector('[data-halo-hermes-routing-link]')?.getAttribute('href')
		).toBe('/settings/hermes');
		app.$destroy();
		target.remove();

		user.set({ role: 'user' } as any);
		panel = await mount();
		note = panel.querySelector('[data-halo-hermes-effort-note]');
		expect(note.textContent).toContain('只改这个对话');
		expect(note.querySelectorAll('a').length).toBe(0);
		expect(panel.querySelector('[data-halo-hermes-routing-link]')).toBeFalsy();
		user.set(undefined as any);
	});

	it('says a dispatch covers the next message only, readable without hovering', async () => {
		const panel: any = await mount({ dispatch: 'codex' });
		const hint = panel.querySelector('[data-halo-hermes-dispatch-hint]');
		expect(hint.textContent).toContain('交给 Codex 在后台独占执行');
		expect(hint.textContent).toContain('只对下一条消息生效');
		expect(panel.textContent).toContain('交给官方 Claude、codex、offiagy 等执行者时它们用自己的模型');
		expect(panel.querySelector('[data-halo-hermes-effort-note]').textContent).toContain(
			'执行者用它们自己的设置'
		);
	});

	it('is about who does it: 直接 and the three runners used most first, two to a row', async () => {
		const panel: any = await mount();
		const choices = () =>
			Array.from(panel.querySelectorAll('[data-halo-hermes-dispatch]')).map((el: any) =>
				el.getAttribute('data-halo-hermes-dispatch')
			);
		expect(panel.textContent).toContain('谁来执行');
		expect(choices()).toEqual(['direct', 'officlaude', 'codex', 'offiagy']);
		expect(panel.querySelector('[role="radiogroup"]').className).toContain('grid-cols-2');
		// the 方式 live in the composer's own picker now
		for (const mode of ['auto', 'answer', 'discuss', 'team']) {
			expect(panel.querySelector(`[data-halo-hermes-dispatch="${mode}"]`)).toBeFalsy();
		}
		const more = panel.querySelector('[data-halo-hermes-more]') as any;
		expect(more.getAttribute('aria-expanded')).toBe('false');
		more.click();
		await waitFor(() => choices().length === 8, 'the other runners');
		expect(choices()).toEqual([
			'direct',
			'officlaude',
			'codex',
			'offiagy',
			'reclaude',
			'cchclaude',
			'anyclaude',
			'agy'
		]);
	});

	it('opens 更多 while one of its runners is picked', async () => {
		const panel: any = await mount({ dispatch: 'cchclaude' });
		const cch = panel.querySelector('[data-halo-hermes-dispatch="cchclaude"]') as any;
		expect(cch.getAttribute('aria-checked')).toBe('true');
		expect(panel.querySelector('[data-halo-hermes-more]')).toBeFalsy();
		expect(panel.querySelector('[data-halo-hermes-dispatch-hint]').textContent).toContain(
			'交给 Claude Code（自己的 cch 中转）在后台独占执行'
		);
		expect(
			(target.querySelector('[data-halo-hermes-options-summary]') as any)?.textContent
		).toContain('cchclaude');
	});

	it('with a 方式 picked, no runner applies; picking one takes the 方式 off', async () => {
		const panel: any = await mount({ dispatch: 'answer' });
		const button = target.querySelector('[data-halo-hermes-options] > button') as any;
		const summary = () =>
			(target.querySelector('[data-halo-hermes-options-summary]') as any)?.textContent ?? '';
		expect(button.hasAttribute('data-halo-hermes-options-muted')).toBe(true);
		expect(summary()).toContain('不适用');
		expect(panel.querySelector('[data-halo-hermes-mode-note]').textContent).toContain(
			'下一条消息用「精答」方式，不经过 Hermes'
		);
		expect(panel.querySelectorAll('[role="radio"][aria-checked="true"]')).toHaveLength(0);
		expect(panel.querySelector('[data-halo-hermes-model-note]').textContent).toContain(
			'这条消息用「精答」，不经过 Hermes 的模型'
		);

		(panel.querySelector('[data-halo-hermes-dispatch="codex"]') as any).click();
		await waitFor(
			() =>
				panel.querySelector('[data-halo-hermes-dispatch="codex"]').getAttribute('aria-checked') ===
				'true',
			'codex picked'
		);
		expect(app.$$.ctx[app.$$.props.options].dispatch).toBe('codex');
		expect(button.hasAttribute('data-halo-hermes-options-muted')).toBe(false);
		expect(summary()).toContain('codex');
		expect(panel.querySelector('[data-halo-hermes-mode-note]')).toBeFalsy();
	});

	it('with 自动 picked, says Hermes decides', async () => {
		await mount({ dispatch: 'auto' });
		expect(
			(target.querySelector('[data-halo-hermes-options-summary]') as any)?.textContent
		).toContain('自动决定');
	});

	it('selects official Claude with its own runner id', async () => {
		const panel: any = await mount();
		const official = panel.querySelector('[data-halo-hermes-dispatch="officlaude"]') as any;
		expect(official.textContent).toContain('官方 Claude');
		official.click();
		await sleep(5);
		expect(official.getAttribute('aria-checked')).toBe('true');
		expect(target.querySelector('[data-halo-hermes-options-summary]').textContent).toContain(
			'官方 Claude'
		);
		expect(panel.querySelector('[data-halo-hermes-dispatch-hint]').textContent).toContain(
			'claude.ai'
		);
	});

	it('offers anyclaude and says it is the slow free one', async () => {
		const panel: any = await mount({ dispatch: 'anyclaude' });
		const any = panel.querySelector('[data-halo-hermes-dispatch="anyclaude"]') as any;
		expect(any.getAttribute('aria-checked')).toBe('true');
		expect(panel.querySelector('[data-halo-hermes-dispatch-hint]').textContent).toContain(
			'交给 Claude Code（anyrouter 免费服务，较慢，失败会自动重试）在后台独占执行'
		);
		expect(
			(target.querySelector('[data-halo-hermes-options-summary]') as any)?.textContent
		).toContain('anyclaude');
	});

	it('continues the official account using its Chinese display name', async () => {
		const panel: any = await mount(
			{},
			{ runner: 'officlaude', runId: '20261008-010000-abcdef12', status: 'error' }
		);
		expect(panel.querySelector('[data-halo-hermes-dispatch="continue"]').textContent).toContain(
			'官方 Claude'
		);
		expect(panel.querySelector('[data-halo-hermes-dispatch-hint]').textContent).toContain(
			'交回 官方 Claude'
		);
	});

	it('after a runner report, offers going back to that run first, and "直接" for hermes', async () => {
		const run = { runner: 'reclaude', runId: '20260927-005655-f2dd355f', status: 'success' };
		const panel: any = await mount({}, run);
		const choice = (name: string) =>
			panel.querySelector(`[data-halo-hermes-dispatch="${name}"]`) as any;
		const summary = () =>
			(target.querySelector('[data-halo-hermes-options-summary]') as any)?.textContent ?? '';
		const hint = () => panel.querySelector('[data-halo-hermes-dispatch-hint]').textContent;
		expect(choice('continue').getAttribute('aria-checked')).toBe('true');
		expect(choice('direct').getAttribute('aria-checked')).toBe('false');
		expect(summary()).toContain('接着 reclaude');
		expect(hint()).toContain('交回 reclaude 运行 20260927-005655-f2dd355f 的原会话继续');
		choice('direct').click();
		await waitFor(() => choice('direct').getAttribute('aria-checked') === 'true', 'direct picked');
		expect(choice('continue').getAttribute('aria-checked')).toBe('false');
		expect(summary()).toContain('直接');
		expect(hint()).toContain('Hermes 自己回答');
		choice('continue').click();
		await waitFor(
			() => choice('continue').getAttribute('aria-checked') === 'true',
			'back to the run'
		);
	});

	it('without a report to go back to, "直接" is the default and nothing is added', async () => {
		const panel: any = await mount();
		expect(Boolean(panel.querySelector('[data-halo-hermes-dispatch="continue"]'))).toBe(false);
		expect(
			(panel.querySelector('[data-halo-hermes-dispatch="direct"]') as any).getAttribute(
				'aria-checked'
			)
		).toBe('true');
		expect(Boolean(target.querySelector('[data-halo-hermes-options-summary]'))).toBe(false);
		// no runner word: the chip just names the model Hermes answers with
		expect(target.querySelector('[data-halo-hermes-chip-model]').textContent).toContain('gpt-chat');
	});

	describe('the chip names the model and thinking level Hermes answers with', () => {
		beforeEach(() => {
			api.getHermesModelOptions.mockResolvedValue({
				model: 'gpt-chat',
				provider: 'custom:relay',
				providers: [
					{ slug: 'custom:relay', name: 'relay', current: true, models: ['gpt-chat'] },
					{
						slug: 'custom:deepseek-chat',
						name: 'deepseek-chat',
						current: false,
						models: ['deepseek-chat']
					}
				],
				reasoning_effort: 'xhigh'
			});
		});
		const chip = () => target.querySelector('[data-halo-hermes-options] > button') as HTMLElement;
		const chipText = () => (chip().textContent ?? '').replace(/\s+/g, '');
		const place = async (options: Record<string, string> = {}) => {
			const { writable } = await import('svelte/store');
			const { default: HermesRunOptions } = await import('./HermesRunOptions.svelte');
			target = document.createElement('div');
			document.body.appendChild(target);
			app = new HermesRunOptions({
				target,
				props: { options: { dispatch: '', model: '', provider: '', ...options } },
				context: new Map<string, unknown>([['i18n', writable({ t: (key: string) => key })]])
			});
		};

		it('reads "Hermes · default model · level" without opening the panel', async () => {
			await place();
			await waitFor(() => chip().querySelector('[data-halo-hermes-chip-effort]'), 'the level');
			expect(api.getHermesModelOptions).toHaveBeenCalledTimes(1);
			expect(chip().querySelector('[data-halo-hermes-chip-model]')!.textContent).toBe('· gpt-chat');
			expect(chip().querySelector('[data-halo-hermes-chip-effort]')!.textContent).toBe('· 超高');
			// a phone's chip: one character for the level, the model name keeps the room
			const mark = chip().querySelector('[data-halo-hermes-chip-effort-mark]')!;
			expect(mark.textContent).toBe('超');
			expect(
				chip().querySelector('[data-halo-hermes-chip-effort]')!.getAttribute('class')
			).toContain('max-[599px]:hidden');
			expect(chip().getAttribute('title')).toBe('Hermes 用 gpt-chat，思考强度超高');
			// the default is not a change: not highlighted
			expect(chip().getAttribute('class')).not.toContain('bg-primary-50');
		});

		it('a model the chat picked takes the place of the default and is highlighted', async () => {
			await place({ model: 'deepseek-chat', provider: 'custom:deepseek-chat' });
			await waitFor(() => chip().querySelector('[data-halo-hermes-chip-effort]'), 'the level');
			expect(chipText()).toBe('Hermes·deepseek-chat·超高超');
			expect(chip().getAttribute('class')).toContain('bg-primary-50');
		});

		it("the chat's own level takes the place of the default and is highlighted", async () => {
			await place({ effort: 'low' });
			// the chat's level shows before the list is read; the default model once it is
			await waitFor(() => chip().querySelector('[data-halo-hermes-chip-model]'), 'the model');
			expect(chipText()).toBe('Hermes·gpt-chat·低低');
			expect(chip().getAttribute('title')).toBe('Hermes 用 gpt-chat，思考强度低（这个对话）');
			expect(chip().getAttribute('class')).toContain('bg-primary-50');
		});

		it('a runner keeps its own words: no thinking level, the model only when picked', async () => {
			await place({ dispatch: 'codex' });
			await waitFor(() => api.getHermesModelOptions.mock.calls.length > 0, 'the list read');
			await sleep(20);
			expect(chipText()).toBe('Hermes·codex');
			expect(chip().querySelector('[data-halo-hermes-chip-effort]')).toBeFalsy();
		});

		it('a second composer shows the name at once from the list already read', async () => {
			await place();
			await waitFor(() => chip().querySelector('[data-halo-hermes-chip-model]'), 'the model');
			app.$destroy();
			target.remove();
			await place();
			expect(chip().querySelector('[data-halo-hermes-chip-model]')!.textContent).toBe('· gpt-chat');
			expect(api.getHermesModelOptions).toHaveBeenCalledTimes(1);
		});
	});

	describe('placement', () => {
		const win = window as any;
		const saved = { innerWidth: win.innerWidth, innerHeight: win.innerHeight };
		// The panel's full height (domino has no layout).
		const proto = Object.getPrototypeOf(document.createElement('div'));
		beforeEach(() => {
			Object.defineProperty(proto, 'scrollHeight', {
				configurable: true,
				get() {
					return this.hasAttribute('data-halo-hermes-options-panel') ? 520 : 0;
				}
			});
		});
		afterEach(() => {
			delete proto.scrollHeight;
			delete win.visualViewport;
			Object.assign(win, saved);
		});
		const styleOf = (panel: any) => panel.getAttribute('style') as string;

		it('on a phone with the keyboard up, opens above the button no taller than the room there', async () => {
			Object.assign(win, { innerWidth: 390, innerHeight: 800 });
			win.visualViewport = {
				offsetTop: 0,
				offsetLeft: 0,
				width: 390,
				height: 360,
				addEventListener: () => {},
				removeEventListener: () => {}
			};
			const style = styleOf(await mount({}, null, { top: 300, left: 60, bottom: 332 }));
			expect(style).toContain('top: 292px; transform: translateY(-100%);');
			expect(style).toContain('max-height: 284px;');
			expect(style).toContain('width: 374px;');
			expect(style).toContain('left: 8px;');
		});

		it('opens below a composer in the middle of a phone screen (a new chat)', async () => {
			Object.assign(win, { innerWidth: 390, innerHeight: 800 });
			const style = styleOf(await mount({}, null, { top: 260, left: 60, bottom: 292 }));
			expect(style).toContain('top: 300px;');
			expect(style).not.toContain('translateY');
			expect(style).toContain('max-height: 492px;');
		});

		it('on a wide screen with room above, opens above at its own width', async () => {
			Object.assign(win, { innerWidth: 1280, innerHeight: 800 });
			const style = styleOf(await mount({}, null, { top: 700, left: 400, bottom: 732 }));
			expect(style).toContain('top: 692px; transform: translateY(-100%);');
			expect(style).toContain('max-height: 684px;');
			expect(style).toContain('width: 288px;');
			expect(style).toContain('left: 400px;');
		});
	});

	it('keeps showing a model picked earlier that the list no longer offers', async () => {
		await mount({ model: '[free]claude-opus-5', provider: 'custom:relay' });
		expect(optionTexts()).toEqual([
			'默认（gpt-chat）',
			'[free]claude-opus-5',
			'claude-chat',
			'deepseek-chat'
		]);
	});

	it('groups logged-in OpenAI Codex OAuth models cleanly under their own optgroup', async () => {
		api.getHermesModelOptions.mockResolvedValue({
			model: 'gpt-chat',
			provider: 'custom:gpt-chat',
			providers: [
				{ slug: 'custom:gpt-chat', name: 'gpt-chat', current: true, models: ['gpt-chat'] },
				{
					slug: 'custom:deepseek-chat',
					name: 'deepseek-chat',
					current: false,
					models: ['deepseek-chat']
				},
				{
					slug: 'openai-codex',
					name: 'ChatGPT or Codex Subscription',
					current: false,
					models: ['gpt-6.2-sol', 'gpt-5.6-sol']
				}
			]
		});
		const panel: any = await mount();
		const groups = Array.from(panel.querySelectorAll('optgroup')) as any[];
		expect(groups).toHaveLength(1);
		expect(groups[0].getAttribute('label')).toBe('ChatGPT / Codex（已登录）');
		expect(optionTexts()).toEqual(['默认（gpt-chat）', 'deepseek-chat', 'gpt-6.2-sol', 'gpt-5.6-sol']);
	});
});
