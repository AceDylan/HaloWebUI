// Mounts the 「Hermes 模型」 page on its 「/work 策略」 tab with a gateway that has the strategy
// engine (the GET is one the plugin computed, src/lib/utils/work-strategy.fixture.json): the
// presets, a seat edit moving its steps, the review policy's and the audit's rules, the
// debounced preview and its errors, save (version 2) and its errors, restore and roll back, and
// the old card for a gateway without a strategy.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';
import type { Writable } from 'svelte/store';
import type { HermesWorkConfigResponse, WorkStrategy } from '$lib/apis/hermes';
import fixture from '$lib/utils/work-strategy.fixture.json';

installDominoDom('http://localhost/');

const nav = vi.hoisted(() => ({ page: null as unknown as Writable<{ url: URL }> }));
vi.mock('$app/stores', async () => {
	const { writable } = await import('svelte/store');
	nav.page = writable({ url: new URL('http://localhost/settings/hermes?tab=work') });
	return { page: nav.page };
});
const goto = vi.hoisted(() =>
	vi.fn(async (href: string) => nav.page.set({ url: new URL(href, 'http://localhost') }))
);
vi.mock('$app/navigation', () => ({ goto }));

const api = vi.hoisted(() => ({
	getHermesStatus: vi.fn(),
	getHermesAgyPrefs: vi.fn(),
	saveHermesAgyPrefs: vi.fn(),
	getHermesRouting: vi.fn(),
	saveHermesRouting: vi.fn(),
	getHermesWorkConfig: vi.fn(),
	saveHermesWorkConfig: vi.fn(),
	saveHermesWorkStrategy: vi.fn(),
	previewHermesWorkConfig: vi.fn(),
	rollbackHermesWorkConfig: vi.fn(),
	workHistory: vi.fn(),
	rollbackHermesRouting: vi.fn(),
	probeHermesRoutingModel: vi.fn(),
	previewHermesModelSync: vi.fn(),
	applyHermesModelSync: vi.fn()
}));
vi.mock('$lib/apis/hermes', () => api);
const teams = vi.hoisted(() => ({ getTeamRecords: vi.fn() }));
vi.mock('$lib/apis/teams', async (original) => ({ ...((await original()) as object), ...teams }));
vi.mock('$lib/apis/haloclaw', () => ({ getHaloClawConfig: vi.fn(async () => ({})) }));
vi.mock('svelte-sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));
const response = (over: Partial<HermesWorkConfigResponse> = {}): HermesWorkConfigResponse => ({
	...(clone(fixture) as unknown as HermesWorkConfigResponse),
	save_revision: 'a'.repeat(64),
	...over
});
const legacyResponse = () => {
	const { config, defaults, runners, steps_meta, presets_meta } = response();
	return { config, defaults, runners, steps_meta, presets_meta } as HermesWorkConfigResponse;
};

const snapshot = () => ({
	models: ['gpt-chat', 'deepseek-chat'].map((id) => ({
		id,
		model: id,
		provider: `custom:${id}`,
		base_url: 'http://gw/v1',
		api_mode: 'chat_completions'
	})),
	routing: {
		main: 'deepseek-chat',
		fallback: ['gpt-chat'],
		delegation: { model: '', fallback: [] },
		auxiliary: {},
		media: { model: '', timeout: 300 }
	},
	revision: 'rev-1',
	history: []
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const waitFor = async <T>(fn: () => T, what: string, ms = 8000): Promise<NonNullable<T>> => {
	const started = Date.now();
	for (;;) {
		const v = fn();
		if (v) return v as NonNullable<T>;
		if (Date.now() - started > ms) throw new Error(`timed out waiting for ${what}`);
		await sleep(15);
	}
};
const text = (el: Element | null | undefined) =>
	(el?.textContent ?? '').replace(/\s+/g, ' ').trim();
const choose = (select: HTMLSelectElement, value: string) => {
	select.value = value;
	select.dispatchEvent(new Event('change'));
};
const click = (root: ParentNode, sel: string) => {
	const el = root.querySelector<HTMLElement>(sel);
	if (!el) throw new Error(`no ${sel}`);
	el.click();
};

let app: { $destroy: () => void } | null = null;
let target: HTMLElement | null = null;

const mount = async (until = '[data-work-strategy]') => {
	(globalThis as unknown as { localStorage: Record<string, string> }).localStorage.token = 'tok';
	const { default: Page } = await import('./HermesRouting.svelte');
	nav.page.set({ url: new URL('http://localhost/settings/hermes?tab=work') });
	target = document.createElement('div');
	document.body.appendChild(target);
	app = new Page({ target });
	await waitFor(() => target!.querySelector(until), until);
	return target;
};
const editor = (root: HTMLElement) => root.querySelector('[data-work-strategy]')!;
const row = (root: HTMLElement, jump: string) =>
	root.querySelector<HTMLElement>(`[data-ref-row="${jump}"]`);
const workTabCount = (root: HTMLElement) =>
	text(
		Array.from(root.querySelectorAll('.hr-tabs [role="tab"], .hr-tabs button'))
			.find((b) => text(b).includes('/work 策略'))
			?.querySelector('.hr-tab-dirty')
	);

beforeEach(async () => {
	// the page keeps the last routing it read for the next visit: each test reads its own
	(await import('./HermesRouting.svelte')).forgetLastHermesRouting();
	api.getHermesStatus.mockResolvedValue({ version: '0.21.2', status: 'ok', platforms: [] });
	api.getHermesRouting.mockResolvedValue(snapshot());
	api.getHermesAgyPrefs.mockRejectedValue(new Error('no agy'));
	api.getHermesWorkConfig.mockResolvedValue(response());
	api.previewHermesWorkConfig.mockImplementation(async () => ({
		ok: true,
		...clone(fixture.preview.default)
	}));
	api.saveHermesWorkStrategy.mockImplementation(async () => response());
	teams.getTeamRecords.mockResolvedValue({ records: null });
	(await import('$lib/components/teams/track-record')).forgetRecords();
});

afterEach(() => {
	app?.$destroy();
	target?.remove();
	app = null;
	vi.clearAllMocks();
});

describe('/work strategy editor', () => {
	it('an open step says how its executor did at that step', async () => {
		const strategy = response().strategy!;
		const dev = strategy.steps.dev as { seat?: string; runner?: string };
		const runner = dev.seat ? strategy.seats.find((s) => s.id === dev.seat)!.runner : dev.runner!;
		teams.getTeamRecords.mockResolvedValue({
			min: 8, recent: 20,
			records: [{ executor: runner, group: 'step:dev', label: '后端 / 全栈开发', runs: 12, judged: 12, first_pass: 9, clean: 12, median: 1080, items: [] }]
		});
		const root = await mount();
		expect(!!root.querySelector('[data-track-record]')).toBe(false); // closed rows stay as they are
		click(row(root, 'work-step:dev')!, '.ws-row-sum');
		const line = await waitFor(() => row(root, 'work-step:dev')!.querySelector('[data-track-record]'), 'record');
		expect(text(line)).toContain('最近 12 次，一次过审 9 次，通常 18 分钟');
	});

	it('shows the editor for a strategy gateway and the old card for an older one', async () => {
		const root = await mount();
		expect(root.querySelector('[data-jump="work"]')).toBeFalsy();
		expect(root.querySelectorAll('[data-preset-tab]')).toHaveLength(3);
		// the saved preview first: no request until something changes
		expect(text(root.querySelector('[data-work-preview]'))).toContain('AGY 出规划');
		expect(api.previewHermesWorkConfig).not.toHaveBeenCalled();
		app!.$destroy();
		target!.remove();

		api.getHermesWorkConfig.mockResolvedValue(legacyResponse());
		// another gateway: nothing read from the first one shows first
		(await import('./HermesRouting.svelte')).forgetLastHermesRouting();
		const old = await mount('[data-jump="work"]');
		expect(old.querySelector('[data-work-strategy]')).toBeFalsy();
		expect(text(old.querySelector('[data-lane="work"]'))).toContain('codex');
	});

	it('keeps a stale draft, compares changes, and only saves the rebased strategy after another click', async () => {
		const root = await mount();
		click(root, '[data-work-flag="dual_plan"]');
		await waitFor(() => workTabCount(root), 'local edit');
		const latest = response({ save_revision: 'b'.repeat(64) });
		latest.strategy!.review.fix_by = 'author';
		api.getHermesWorkConfig.mockResolvedValue(latest);
		api.saveHermesWorkStrategy.mockRejectedValueOnce(
			Object.assign(new Error('已变化'), { status: 409 })
		);
		click(root, '.hr-save');
		await waitFor(() => root.querySelector('[data-work-conflict]'), 'conflict');
		expect(text(root.querySelector('[data-work-conflict]'))).toContain('原作者修');
		expect(root.querySelector('[data-work-flag="dual_plan"]')?.getAttribute('aria-checked')).toBe(
			'true'
		);
		expect(root.querySelector<HTMLButtonElement>('.hr-save')!.disabled).toBe(true);
		click(root, '[data-work-rebase]');
		await waitFor(() => !root.querySelector('[data-work-conflict]'), 'rebased');
		expect(api.saveHermesWorkStrategy).toHaveBeenCalledTimes(1);
		click(root, '.hr-save');
		await waitFor(() => api.saveHermesWorkStrategy.mock.calls.length === 2, 'explicit save');
		const [, cfg, rev] = api.saveHermesWorkStrategy.mock.calls[1];
		expect(cfg.dual_plan).toBe(true);
		expect(cfg.review.fix_by).toBe('author');
		expect(rev).toBe('b'.repeat(64));
	});

	it('never silently sends a v2 draft without a checked-save revision', async () => {
		api.getHermesWorkConfig.mockResolvedValue(response({ save_revision: undefined }));
		const root = await mount();
		click(root, '[data-work-flag="dual_plan"]');
		await waitFor(() => workTabCount(root), 'dirty');
		click(root, '.hr-save');
		await waitFor(() => root.querySelector('[data-save-error]'), 'notice');
		expect(text(root.querySelector('[data-save-error]'))).toContain('更新插件');
		expect(api.saveHermesWorkStrategy).not.toHaveBeenCalled();
		expect(api.saveHermesWorkConfig).not.toHaveBeenCalled();
	});

	it('switches presets: each has its own switches and substeps', async () => {
		const root = await mount();
		const flag = (key: string) =>
			root.querySelector(`[data-work-flag="${key}"]`)!.getAttribute('aria-checked');
		expect(flag('dual_plan')).toBe('false');
		expect(row(root, 'work-sub:plan_alt')).toBeFalsy();
		click(root, '[data-preset-tab="deep"]');
		await waitFor(() => editor(root).getAttribute('data-preset') === 'deep', 'deep');
		expect(flag('dual_plan')).toBe('true');
		expect(row(root, 'work-sub:plan_alt')).toBeTruthy();
		// a substep inherits its main step until set
		expect(text(row(root, 'work-sub:plan_alt'))).toContain('继承');
		click(root, '[data-preset-tab="fast"]');
		await waitFor(() => editor(root).getAttribute('data-preset') === 'fast', 'fast');
		expect(flag('plan_review')).toBe('false');
	});

	it('a seat edit moves every step that uses it, marks it unsaved and saves version 2', async () => {
		const root = await mount();
		click(root, '[data-seat="backend"] .ws-row-sum');
		const runner = await waitFor(
			() =>
				root.querySelector<HTMLSelectElement>('[data-seat="backend"] select[aria-label$="执行器"]'),
			'seat runner'
		);
		choose(runner, 'cchclaude');
		await waitFor(
			() => text(row(root, 'work-step:dev')).includes('cchclaude'),
			'dev follows the seat'
		);
		// every profile's lane follows through the seat
		expect(text(root.querySelector('[data-lane="work-fast"]'))).toContain('cchclaude');
		expect(workTabCount(root)).toBe('1');
		expect(root.querySelector('[data-seat="backend"]')!.hasAttribute('data-dirty')).toBe(true);
		// the seat says where it is used, and cannot go while it is
		expect(text(root.querySelector('[data-seat="backend"] .ws-uses'))).toContain(
			'默认 · 后端 / 全栈开发'
		);
		expect(root.querySelector<HTMLButtonElement>('[data-delete-seat="backend"]')!.disabled).toBe(
			true
		);

		click(root, '.hr-save');
		await waitFor(() => api.saveHermesWorkStrategy.mock.calls.length, 'save');
		const sent = api.saveHermesWorkStrategy.mock.calls[0][1] as WorkStrategy;
		expect(sent.version).toBe(2);
		expect(api.saveHermesWorkStrategy.mock.calls[0][2]).toBe('a'.repeat(64));
		expect(sent.steps.dev).toEqual({ seat: 'backend' });
		expect(sent.seats.find((s) => s.id === 'backend')!.runner).toBe('cchclaude');
		expect(api.saveHermesWorkConfig).not.toHaveBeenCalled();
	});

	it('review policy: fix in parts only with the split on; a named fixer, then a front-end one', async () => {
		const root = await mount();
		const separate = () => root.querySelector<HTMLButtonElement>('[data-review-split="separate"]')!;
		// the reviewer fixes as it goes: no split; no rounds to set anywhere (reviews run until they pass)
		expect(separate().disabled).toBe(true);
		expect(root.querySelector('[data-review-rounds]')).toBeFalsy();
		expect(root.querySelector('[data-audit-rounds]')).toBeFalsy();
		click(root, '[data-fix-by="fixer"]');
		await waitFor(() => row(root, 'work-review:fixer'), 'fixer row');
		// starts from whoever writes the code
		expect(text(row(root, 'work-review:fixer'))).toContain('后端席');
		expect(separate().disabled).toBe(false);
		click(root, '[data-review-split="separate"]');
		await waitFor(() => row(root, 'work-review:fixer_frontend'), 'front-end fixer');
		expect(text(row(root, 'work-review:fixer_frontend'))).toContain('同后端修复者');
		// the split off: 分开修 greys out and the note says it falls back
		click(root, '[data-work-flag="split_dev"]');
		await waitFor(() => separate().disabled, 'separate disabled');
		expect(text(root.querySelector('[data-review-degrade]'))).toContain('会自动按一起修执行');
		expect(row(root, 'work-review:fixer_frontend')).toBeFalsy();
	});

	it('the review before release: a runner that cannot review is not offered', async () => {
		const root = await mount();
		expect(row(root, 'work-audit:reviewer')).toBeFalsy();
		click(root, '[data-audit-switch]');
		await waitFor(() => row(root, 'work-audit:reviewer'), 'audit rows');
		click(row(root, 'work-audit:reviewer')!, '.ws-row-sum');
		choose(
			await waitFor(
				() =>
					row(root, 'work-audit:reviewer')!.querySelector<HTMLSelectElement>(
						'select[aria-label$="由谁做"]'
					),
				'source'
			),
			'custom'
		);
		const runner = await waitFor(
			() =>
				row(root, 'work-audit:reviewer')!.querySelector<HTMLSelectElement>(
					'select[aria-label$="执行器"]'
				),
			'runner'
		);
		const hermes = Array.from(runner.querySelectorAll('option')).find((o) => o.value === 'hermes')!;
		expect(hermes.disabled).toBe(true);
		expect(text(hermes)).toContain('不能做独立审查');
		// the fixer defaults to the Claude family
		expect(text(row(root, 'work-audit:fixer'))).toContain('自动');
	});

	it('previews a changed draft once, after the edits settle, and points at an error', async () => {
		api.previewHermesWorkConfig.mockResolvedValue({
			ok: false,
			error: '默认工作流 · 后端 / 全栈开发：引用的席位「nope」不存在'
		});
		const root = await mount();
		click(root, '[data-work-flag="ui_review"]');
		click(root, '[data-work-flag="ui_review"]');
		click(root, '[data-work-flag="dual_plan"]');
		expect(api.previewHermesWorkConfig).not.toHaveBeenCalled();
		const error = await waitFor(() => root.querySelector('[data-preview-error]'), 'preview error');
		expect(api.previewHermesWorkConfig).toHaveBeenCalledTimes(1);
		const body = api.previewHermesWorkConfig.mock.calls[0][1];
		expect(body.preset).toBe('default');
		expect(body.config.version).toBe(2);
		expect(body.config.dual_plan).toBe(true);
		expect(text(error)).toContain('引用的席位「nope」不存在');
		// the way down to the preview (one column) says so too
		const down = root.querySelector('[data-preview-jump]')!;
		expect(down.getAttribute('data-state')).toBe('down');
		expect(text(down)).toContain('预览有问题');
		click(error, 'button');
		await waitFor(() => row(root, 'work-step:dev')?.hasAttribute('data-open'), 'the step opens');
	});

	it('one tap from the top of the editor down to the preview, which counts its steps', async () => {
		const root = await mount();
		const down = await waitFor(
			() => root.querySelector<HTMLElement>('[data-preview-jump]'),
			'the preview jump'
		);
		expect(down.hasAttribute('data-state')).toBe(false);
		expect(text(down)).toContain(`看怎么跑 · ${fixture.preview.default.steps.length} 步`);
		down.click();
		await waitFor(
			() => root.querySelector('[data-work-preview]')!.hasAttribute('data-flash'),
			'the preview lights up'
		);
		expect(root.querySelector('[data-work-preview]')!.getAttribute('data-jump')).toBe(
			'work-preview'
		);
	});

	it('a save Hermes refuses shows its message and opens the profile it names', async () => {
		api.saveHermesWorkStrategy.mockRejectedValue(
			new Error('深度多模型 · 交付前独立审查 · 审查者：Hermes 不能在发布流水线里审查')
		);
		const root = await mount();
		click(root, '[data-work-flag="plan_approval"]');
		await waitFor(() => !root.querySelector<HTMLButtonElement>('.hr-save')!.disabled, 'save on');
		click(root, '.hr-save');
		const error = await waitFor(() => root.querySelector('[data-save-error]'), 'save error');
		expect(text(error)).toContain('Hermes 不能在发布流水线里审查');
		await waitFor(() => editor(root).getAttribute('data-preset') === 'deep', 'opens deep');
	});

	it('restores a preset into the draft, and rolls back only after a confirm', async () => {
		api.getHermesWorkConfig.mockResolvedValue(response({ previous: { saved_at: 1764650000 } }));
		api.rollbackHermesWorkConfig.mockResolvedValue({ ...response(), rolled_back: true });
		const root = await mount();
		click(root, '[data-work-flag="dual_plan"]');
		await waitFor(() => workTabCount(root) === '1', 'one change');
		click(root, '[data-restore-preset]');
		await waitFor(() => !workTabCount(root), 'restored');
		expect(api.saveHermesWorkStrategy).not.toHaveBeenCalled();

		click(root, '[data-rollback]');
		const confirm = await waitFor(() => root.querySelector('[data-rollback-confirm]'), 'confirm');
		expect(text(confirm)).toContain('立即生效');
		expect(api.rollbackHermesWorkConfig).not.toHaveBeenCalled();
		click(root, '[data-rollback-go]');
		await waitFor(() => api.rollbackHermesWorkConfig.mock.calls.length, 'rolled back');
		await waitFor(() => !root.querySelector('[data-rollback-confirm]'), 'confirm closes');
	});

	it('previews model, effort and executor before restoring an exact historical version', async () => {
		const history = {
			current: 'c'.repeat(64),
			stable: null,
			versions: [{ id: 'a'.repeat(64), saved_at: 123, builtin: false }]
		};
		const targetStrategy = clone(response().strategy!);
		Object.assign(targetStrategy.seats[0], {
			runner: 'codex',
			model: 'target-model',
			effort: 'xhigh'
		});
		api.getHermesWorkConfig.mockResolvedValue(response({ history }));
		api.workHistory.mockImplementation(async (_token, action) =>
			action === 'preview'
				? { strategy: targetStrategy }
				: response({ history: { ...history, stable: history.versions[0].id } })
		);
		const root = await mount();
		const box = await waitFor(
			() => root.querySelector<HTMLElement>('[data-work-history]'),
			'history'
		);
		click(root, '[data-work-flag="dual_plan"]');
		choose(box.querySelector('select')!, history.versions[0].id);
		await waitFor(() => text(box).includes('target-model'), 'diff');
		expect(text(box)).toContain('xhigh');
		expect(text(box)).toContain('codex');
		expect(text(box)).toContain('1 处未保存');
		expect(api.workHistory.mock.calls.map((args) => args[1])).toEqual(['preview']);
		Array.from(box.querySelectorAll('button'))
			.find((button) => text(button) === '标记此版为稳定版')!
			.click();
		await waitFor(() => text(box).includes(' · 稳定版'), 'marked stable');
		expect(workTabCount(root)).toBe('1');
		Array.from(box.querySelectorAll('button'))
			.find((button) => text(button) === '确认恢复此版本')!
			.click();
		await waitFor(
			() => api.workHistory.mock.calls.some((args) => args[1] === 'restore'),
			'confirmed'
		);
		expect(api.workHistory.mock.calls.at(-1)?.slice(1)).toEqual([
			'restore',
			history.versions[0].id,
			history.current
		]);
	});

	it('hides roll back when there is no previous save', async () => {
		const root = await mount();
		expect(root.querySelector('[data-rollback]')).toBeFalsy();
	});

	it('the save bar’s change opens its preset and block', async () => {
		const root = await mount();
		click(root, '[data-preset-tab="deep"]');
		await waitFor(() => editor(root).getAttribute('data-preset') === 'deep', 'deep');
		click(root, '[data-work-flag="plan_approval"]');
		click(root, '[data-preset-tab="default"]');
		await waitFor(() => editor(root).getAttribute('data-preset') === 'default', 'back to default');
		await waitFor(() => root.querySelector('.hr-bar-changes'), 'the change list');
		click(root, '.hr-bar-changes');
		const item = await waitFor(
			() => root.querySelector<HTMLElement>('.hr-pop-item[data-change-jump="work-flags"]'),
			'change item'
		);
		expect(text(item)).toContain('深度 /work · 方案拍板');
		item.click();
		await waitFor(() => editor(root).getAttribute('data-preset') === 'deep', 'jumps to deep');
		// the deep lane of the route map reads as changed
		expect(root.querySelector('[data-lane="work-deep"]')!.hasAttribute('data-dirty')).toBe(true);
	});
});
