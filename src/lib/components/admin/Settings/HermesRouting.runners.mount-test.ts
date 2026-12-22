// Mounts the 「Hermes 模型」 page on its 「Runner」 tab: pick a model and effort, see the save bar
// follow, save only what changed, and keep the edits when the server's value moved meanwhile.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';
import { toast } from 'svelte-sonner';
import type { SvelteComponent } from 'svelte';
import type { Writable } from 'svelte/store';

installDominoDom('http://localhost/');

const nav = vi.hoisted(() => ({ page: null as unknown as Writable<{ url: URL }> }));
vi.mock('$app/stores', async () => {
	const { writable } = await import('svelte/store');
	nav.page = writable({ url: new URL('http://localhost/settings/hermes?tab=runners') });
	return { page: nav.page };
});
vi.mock('$app/navigation', () => ({
	goto: vi.fn(async (href: string) => nav.page.set({ url: new URL(href, 'http://localhost') }))
}));
vi.mock('$lib/apis/haloclaw', () => ({ getHaloClawConfig: vi.fn(async () => ({})) }));
vi.mock('svelte-sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const api = vi.hoisted(() => ({
	getHermesStatus: vi.fn(async () => ({ status: 'ok', platforms: [], checks: {} })),
	getHermesAgyPrefs: vi.fn(async () => ({
		card: { model: '', default: '', signed_in: true },
		teams: { ui_runner: 'offiagy', ui_choices: [], offiagy_model: '', offiagy_models: [] }
	})),
	getHermesRouting: vi.fn(async () => ({
		models: [{ id: 'gpt-chat', model: 'gpt-chat', provider: 'custom:gpt-chat' }],
		routing: {
			main: 'gpt-chat',
			fallback: [],
			delegation: { model: '', fallback: [] },
			auxiliary: {},
			media: { model: '', timeout: 300 }
		},
		revision: 'r1',
		history: []
	})),
	getHermesWorkConfig: vi.fn(async () => {
		throw new Error('not here');
	}),
	getHermesRunnerSettings: vi.fn(),
	saveHermesRunnerSettings: vi.fn()
}));
vi.mock('$lib/apis/hermes', () => api);

const claude = [
	{ id: 'opus', name: 'Opus 5.6', efforts: ['low', 'high', 'xhigh'], common: true },
	{ id: 'fable', name: 'Fable 5.2', efforts: ['low', 'high', 'xhigh'], common: true }
];
const base = {
	engine: 'Claude Code',
	scope: '',
	editable: true,
	reason: '',
	default_model: null,
	effort_optional: true,
	efforts: ['low', 'high', 'xhigh'],
	models_at: 0,
	error: ''
};
const settings = (over: Record<string, Record<string, unknown>> = {}) => ({
	runners: [
		{ ...base, name: 'officlaude', model: 'opus', effort: 'high', models: claude },
		{ ...base, name: 'reclaude', model: 'opus', effort: 'high', follow: true, models: claude },
		{
			...base,
			name: 'cchclaude',
			model: 'claude-chat',
			effort: 'high',
			long_context: true,
			models: [
				{ id: 'claude-chat', common: true },
				...Array.from({ length: 50 }, (_, i) => ({ id: `vendor/model-${i}` }))
			]
		},
		{ ...base, name: 'agy', editable: false, reason: '账号登录', model: '', effort: '', models: [] }
	].map((row) => ({ ...row, ...(over[row.name] ?? {}) }))
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let app: SvelteComponent | undefined;
let root: HTMLElement;
const text = (el?: Element | null) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
const card = (name: string) => root.querySelector(`[data-runner-row="${name}"]`) as HTMLElement;
const bar = () => root.querySelector('.hr-bar') as HTMLElement;
const effort = (name: string, value: string) =>
	card(name).querySelector(`[data-effort="${value}"]`) as HTMLElement;
const button = (scope: Element, label: string) =>
	Array.from(scope.querySelectorAll('button')).find((b) =>
		text(b).includes(label)
	) as HTMLButtonElement;
const pickModel = (name: string, value: string) => {
	const select = card(name).querySelector('select') as HTMLSelectElement;
	for (const option of Array.from(select.querySelectorAll('option'))) {
		option.selected = option.value === value;
	}
	select.value = value;
	select.dispatchEvent(new Event('change'));
};

beforeEach(async () => {
	localStorage.token = 'tok';
	const { default: Page, forgetLastHermesRouting } = await import('./HermesRouting.svelte');
	forgetLastHermesRouting();
	api.getHermesRunnerSettings.mockResolvedValue(settings());
	nav.page.set({ url: new URL('http://localhost/settings/hermes?tab=runners') });
	root = document.createElement('div');
	document.body.appendChild(root);
	app = new Page({ target: root });
	for (let i = 0; i < 300 && !card('officlaude'); i++) await sleep(15);
});
afterEach(() => {
	app?.$destroy();
	root?.remove();
	vi.clearAllMocks();
});

describe('Runner tab', () => {
	it('saves only the runner that changed, with the value it was read at', async () => {
		expect(api.getHermesRunnerSettings).toHaveBeenCalledTimes(1);
		expect(effort('officlaude', 'high').getAttribute('aria-checked')).toBe('true');
		pickModel('officlaude', 'fable');
		await sleep(20);
		effort('officlaude', 'xhigh').click();
		await sleep(20);
		expect(text(bar())).toContain('officlaude：opus · 高 → fable · 超高');
		// reclaude follows and says so before the save
		expect(text(card('reclaude').querySelector('[data-runner-follows]'))).toContain('fable');
		api.saveHermesRunnerSettings.mockResolvedValue(
			settings({ officlaude: { model: 'fable', effort: 'xhigh' } })
		);
		button(bar(), '保存并生效').click();
		await sleep(30);
		expect(api.saveHermesRunnerSettings).toHaveBeenCalledWith('tok', {
			officlaude: { model: 'fable', effort: 'xhigh', was: { model: 'opus', effort: 'high' } }
		});
		expect(text(bar())).toContain('没有未保存的改动');
	});

	it('sets reclaude apart, searches a long list, and explains a runner that cannot be set', async () => {
		expect(card('reclaude').querySelector('select')).toBeFalsy();
		card('reclaude').querySelector<HTMLElement>('[data-follow="no"]')!.click();
		await sleep(20);
		expect(card('reclaude').querySelector('select')).toBeTruthy();
		button(card('cchclaude'), '从全部 51 个里搜').click();
		await sleep(20);
		const input = card('cchclaude').querySelector<HTMLInputElement>('input[type="search"]')!;
		input.value = 'model-4';
		input.dispatchEvent(new Event('input'));
		await sleep(20);
		const found = card('cchclaude').querySelectorAll<HTMLElement>('[data-runner-found] button');
		expect(found).toHaveLength(11);
		found[1].click();
		await sleep(20);
		expect(text(bar())).toContain('cchclaude：claude-chat（1M） · 高 → vendor/model-40（1M） · 高');
		expect(card('cchclaude').querySelector('input[type="search"]')).toBeFalsy();
		expect(text(card('agy'))).toContain('账号登录');
		button(bar(), '放弃').click();
		await sleep(20);
		expect(card('reclaude').querySelector('select')).toBeFalsy();
	});

	it('keeps the edit and shows the new value when it was changed elsewhere', async () => {
		effort('officlaude', 'low').click();
		await sleep(20);
		api.saveHermesRunnerSettings.mockRejectedValue(
			Object.assign(new Error('官方 Claude 的设置刚在别处改过'), { status: 409 })
		);
		api.getHermesRunnerSettings.mockResolvedValue(settings({ officlaude: { effort: 'xhigh' } }));
		button(bar(), '保存并生效').click();
		await sleep(40);
		expect(toast.error).toHaveBeenCalledWith('官方 Claude 的设置刚在别处改过');
		expect(text(bar())).toContain('officlaude：opus · 超高 → opus · 低');
	});
});
