// Mount tests for 玩法融入正事第三批 (#372-#378), covering normal flows, edge cases, and playLayer=false.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComponentType, SvelteComponent } from 'svelte';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');
// loaded before the DOM is there, Svelte takes itself for a server and never animates
const { get, writable } = await import('svelte/store');

const nav = vi.hoisted(() => ({ goto: vi.fn() }));
vi.mock('$app/navigation', () => nav);
vi.mock('dompurify', () => ({ default: { sanitize: (html: unknown) => String(html ?? '') } }));
vi.mock('svelte-sonner', () => ({
	toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }
}));

const hermesApi = vi.hoisted(() => ({
	getOrbitState: vi.fn(async () => ({ n: {}, lo: {}, own: [], day: {}, pref: {}, doc: {}, at: 0 })),
	saveOrbitState: vi.fn(async (_t: string, s: unknown) => s),
	getRunnerVoyages: vi.fn(async () => ({ voyages: [], later: {} }))
}));
vi.mock('$lib/apis/hermes', async (original) => ({
	...((await original()) as object),
	getOrbitState: hermesApi.getOrbitState,
	saveOrbitState: hermesApi.saveOrbitState,
	getRunnerVoyages: hermesApi.getRunnerVoyages
}));

const sleep = (ms = 25) => new Promise((r) => setTimeout(r, ms));
const i18nCtx = () =>
	new Map([
		[
			'i18n',
			writable({
				t: (s: string, o: Record<string, unknown> = {}) =>
					s.replace(/\{\{(\w+)\}\}/g, (_, k) => `${o[k] ?? ''}`),
				language: 'zh-CN',
				resolvedLanguage: 'zh-CN'
			})
		]
	]);

let stores: typeof import('$lib/stores');
let uiStore: typeof import('./ui');
let TaskStrip: ComponentType;
let Flight: ComponentType;
let HermesApprovalDialog: ComponentType;
let BranchCompare: ComponentType;
let ThinkingIndicator: ComponentType;
let RenderBay: ComponentType;
let AssistantDexBar: ComponentType;
let RunConsole: ComponentType;
let app: SvelteComponent | null = null;

beforeAll(async () => {
	stores = await import('$lib/stores');
	uiStore = await import('./ui');
	TaskStrip = (await import('./TaskStrip.svelte')).default;
	Flight = (await import('./Flight.svelte')).default;
	HermesApprovalDialog = (await import('$lib/components/chat/HermesApprovalDialog.svelte')).default;
	BranchCompare = (await import('$lib/components/chat/Messages/BranchCompare.svelte')).default;
	ThinkingIndicator = (await import('$lib/components/chat/Messages/ThinkingIndicator.svelte')).default;
	RenderBay = (await import('$lib/components/starcore/RenderBay.svelte')).default;
	AssistantDexBar = (await import('./AssistantDexBar.svelte')).default;
	RunConsole = (await import('$lib/components/starcore/RunConsole.svelte')).default;
}, 120000);

beforeEach(() => {
	localStorage.clear();
	sessionStorage.clear();
	localStorage.token = 'tok';
	stores.user.set({ id: 'batch3-u', role: 'admin', name: 'Tester' } as never);
	stores.settings.set({ playLayer: true } as never);
	stores.hermesBackgroundRuns.set([]);
	stores.workActivity.set([]);
	stores.hermesActiveRuns.set([]);
	stores.models.set([
		{ id: 'm-gpt', name: 'GPT-5' },
		{ id: 'm-ds', name: 'DeepSeek' }
	] as never);
	nav.goto.mockReset();
});

afterEach(() => {
	app?.$destroy();
	app = null;
	document.body.innerHTML = '';
});

describe('#372 TaskStrip & RunConsole all-mode waiting bridge', () => {
	it('surfaces workbench completion and urgent command approvals, increments taskNews, and jumps via href', async () => {
		const target = document.createElement('div');
		document.body.appendChild(target);
		const onOpen = vi.fn();
		const beforeNews = get(uiStore.taskNews);

		stores.workActivity.set([
			{
				kind: 'answer',
				id: 'ans-1',
				chat_id: 'ans-1',
				title: '性能分析',
				href: '/answer/ans-1',
				started_at: Math.floor(Date.now() / 1000) - 60,
				state: 'running'
			}
		]);

		app = new TaskStrip({ target, props: { onOpen, quiet: false } });
		await sleep();
		expect(target.querySelector('[data-halo-port-live]')?.textContent).toContain('精答进行中');

		stores.workActivity.set([]);
		stores.hermesActiveRuns.set([
			{
				chat_id: 'c-99',
				message_id: 'm1',
				run_id: 'hr-1',
				started_at: Math.floor(Date.now() / 1000),
				steers: 0,
				title: '运维',
				awaiting_approval: true,
				approval: { request_id: 'req-9', command: 'docker restart halowebui' }
			}
		]);
		await sleep();

		expect(get(uiStore.taskNews)).toBeGreaterThan(beforeNews);
		expect(target.querySelector('[data-halo-port-notice="answer"]')).toBeTruthy();
		expect(target.querySelector('[data-halo-port-notice="approval"]')).toBeTruthy();

		(target.querySelector('[data-halo-port-notice="answer"] button') as HTMLButtonElement).click();
		expect(onOpen).toHaveBeenCalledWith('/answer/ans-1');
	});

	it('shows 边等边去星港 on live RunConsole only when playLayer is enabled', async () => {
		const target = document.createElement('div');
		document.body.appendChild(target);
		app = new RunConsole({
			target,
			props: { kind: 'answer', variant: 'page', title: '测试', live: true }
		});
		await sleep();
		expect(target.querySelector('[data-halo-wait-port="answer"]')).toBeTruthy();

		stores.settings.set({ playLayer: false } as never);
		await sleep();
		expect(target.querySelector('[data-halo-wait-port]')).toBeFalsy();
	});
});

describe('#395 a run at work as a small fight', () => {
	it('takes the place of the rail, which stays for whoever does not see it, and folds back', async () => {
		const target = document.createElement('div');
		document.body.appendChild(target);
		const steps = (now: number) => ['分派', '检索', '作答'].map((label, i) => ({ key: `k${i}`, label, state: i < now ? 'done' : i === now ? 'active' : 'pending' }));
		const telemetry = [{ key: 'now', label: '当前动作', value: '读三篇笔记', wide: true }, { key: 'clock', label: '用时', value: '12s' }];
		const q = (sel: string) => target.querySelector(sel) as HTMLElement;
		app = new RunConsole({ target, props: { kind: 'answer', variant: 'page', title: '测试', code: '#1', live: true, steps: steps(1), telemetry } });
		for (let i = 0; i < 600 && !q('[data-halo-battle]'); i++) await sleep(50);
		expect(q('[data-halo-battle]').textContent).toContain('第 2 / 3 步 · 检索');
		expect(q('.say').textContent).toBe('读三篇笔记');
		expect(q('.sc-rail-slot').className).toContain('sr-only');
		expect(target.querySelectorAll('[data-step]').length).toBe(3);
		// what it does now is said in the scene: its read-out is not shown twice (starcore.css)
		expect(q('.sc-stage').hasAttribute('data-fight')).toBe(true);
		app.$set({ steps: steps(2) });
		await sleep();
		expect(q('[data-halo-battle]').textContent).toContain('第 3 / 3 步 · 作答');
		q('[data-halo-battle-fold]').click();
		for (let i = 0; i < 40 && q('[data-halo-battle]'); i++) await sleep(50);
		expect(Boolean(q('[data-halo-battle]'))).toBe(false);
		expect(q('.sc-rail-slot').className).not.toContain('sr-only');
		q('[data-halo-battle-unfold]').click();
		await sleep();
		expect(q('[data-halo-battle]')).toBeTruthy();
		// over: the last foe falls where everyone sees it, then the console is as it was
		app.$set({ live: false, tone: 'done', steps: steps(3) });
		await sleep();
		expect(Boolean(q('[data-halo-battle]'))).toBe(true);
		for (let i = 0; i < 100 && q('[data-halo-battle]'); i++) await sleep(50);
		expect(Boolean(q('[data-halo-battle]'))).toBe(false);
		expect(q('.sc-rail-slot').className).not.toContain('sr-only');
	});
});

describe('#374 Flight station stops and stall rescue', () => {
	it('toggles station log and renders anchor rescue actions when quiet > 0', async () => {
		const target = document.createElement('div');
		document.body.appendChild(target);
		const onAsk = vi.fn();
		const onNudge = vi.fn();
		const onHandoff = vi.fn();

		app = new Flight({
			target,
			props: {
				runId: 'run-flight-1',
				agent: 'officlaude',
				step: 18,
				quiet: 8,
				owner: 'batch3-u',
				lastActivity: 'Bash: pytest tests/',
				onAsk,
				onNudge,
				handoffRunners: ['codex'],
				onHandoff
			}
		});
		await sleep();

		(target.querySelector('[data-halo-flight-stops-toggle="run-flight-1"]') as HTMLButtonElement).click();
		await sleep();
		expect(target.querySelector('[data-halo-flight-stop-detail]')?.textContent).toContain('Bash: pytest tests/');

		expect(target.querySelector('[data-halo-flight-rescue="run-flight-1"]')).toBeTruthy();
		(target.querySelector('[data-halo-flight-rescue-ask]') as HTMLButtonElement).click();
		(target.querySelector('[data-halo-flight-rescue-nudge]') as HTMLButtonElement).click();
		(target.querySelector('[data-halo-flight-rescue-handoff="codex"]') as HTMLButtonElement).click();
		expect(onAsk).toHaveBeenCalledTimes(1);
		expect(onNudge).toHaveBeenCalledTimes(1);
		expect(onHandoff).toHaveBeenCalledWith('codex');
	});
});

describe('#373 BranchCompare blind comparison', () => {
	it('masks model names on toggle, reveals winner with coins, and triggers branch switch', async () => {
		const target = document.createElement('div');
		document.body.appendChild(target);
		const onSelectBranch = vi.fn();
		const history = {
			currentId: 'a2',
			messages: {
				u1: { id: 'u1', role: 'user', parentId: null, childrenIds: ['a1', 'a2'], content: '比较两种方案' },
				a1: { id: 'a1', role: 'assistant', parentId: 'u1', model: 'm-gpt', modelName: 'GPT-5', content: '方案一正文', done: true },
				a2: { id: 'a2', role: 'assistant', parentId: 'u1', model: 'm-ds', modelName: 'DeepSeek', content: '方案二正文', done: true }
			}
		};

		app = new BranchCompare({
			target,
			props: { history, messageId: 'a2', show: true, onSelectBranch },
			context: i18nCtx()
		});
		await sleep(60);

		const toggle = document.querySelector('[data-halo-compare-blind]') as HTMLButtonElement;
		expect(toggle).toBeTruthy();
		toggle.click();
		await sleep();

		expect(document.querySelector('[data-halo-compare-masked="甲"]')).toBeTruthy();
		expect(document.querySelector('[data-halo-compare-masked="乙"]')).toBeTruthy();
		expect(document.body.textContent).not.toContain('GPT-5');
		expect(document.body.textContent).not.toContain('DeepSeek');

		(document.querySelector('[data-halo-compare-pick="甲"]') as HTMLButtonElement).click();
		await sleep(60);

		expect(document.querySelector('[data-halo-chat-blind-result]')).toBeTruthy();
		expect(document.querySelector('[data-halo-chat-blind-coins]')?.textContent).toContain('+30');
		const sw = document.querySelector('[data-halo-chat-blind-switch]') as HTMLButtonElement | null;
		if (sw) {
			sw.click();
			expect(onSelectBranch).toHaveBeenCalledTimes(1);
		}
	});
});

describe('#375 HermesApprovalDialog risk checkpoint', () => {
	it('grades high-risk command with risk stamp and falls back cleanly when playLayer=false', async () => {
		const target = document.createElement('div');
		document.body.appendChild(target);
		app = new HermesApprovalDialog({
			target,
			props: {
				show: true,
				request: {
					title: 'Claude 请求执行命令',
					command: 'rm -rf /tmp/demo',
					description: '清理临时目录',
					choices: ['once', 'deny'],
					timeout: 60,
					requested_at: Math.floor(Date.now() / 1000)
				}
			},
			context: i18nCtx()
		});
		await sleep();

		expect(document.querySelector('[data-halo-approval-stage]')).toBeTruthy();
		expect(document.querySelector('[data-halo-approval-risk="high"]')?.textContent).toContain('红牌');
		expect(document.querySelector('[data-halo-hermes-approval-command]')?.textContent).toBe('rm -rf /tmp/demo');
		expect(document.querySelector('[data-halo-speaker="0"]')).toBeTruthy();

		stores.settings.set({ playLayer: false } as never);
		await sleep();
		expect(document.querySelector('[data-halo-approval-stage]')).toBeFalsy();
		expect(document.querySelector('[data-halo-hermes-approval-command]')?.textContent).toBe('rm -rf /tmp/demo');
	});
});

describe('#376 ThinkingIndicator probe beacon radar', () => {
	it('lights real web_search URLs and previews on tap; hides when skipped or playLayer=false', async () => {
		const target = document.createElement('div');
		document.body.appendChild(target);
		app = new ThinkingIndicator({
			target,
			props: {
				messageTimestamp: Math.floor(Date.now() / 1000) - 10,
				statusHistory: [
					{
						action: 'web_search',
						description: '正在搜索网页',
						done: false,
						urls: ['https://svelte.dev/docs', 'https://vitest.dev/guide']
					}
				]
			},
			context: i18nCtx()
		});
		await sleep();

		expect(target.querySelector('[data-halo-beacon-radar]')).toBeTruthy();
		const first = target.querySelector('[data-halo-beacon]') as HTMLButtonElement;
		first.click();
		await sleep();
		expect(target.querySelector('[data-halo-beacon-preview] a')?.getAttribute('href')).toBe('https://svelte.dev/docs');

		stores.settings.set({ playLayer: false } as never);
		await sleep();
		expect(target.querySelector('[data-halo-beacon-radar]')).toBeFalsy();
	});
});

describe('#377 AssistantDexBar summary and milestone claim', () => {
	it('counts lit/dormant assistants, filters, and claims milestone coins once', async () => {
		const target = document.createElement('div');
		document.body.appendChild(target);
		const now = Math.floor(Date.now() / 1000);
		app = new AssistantDexBar({
			target,
			props: {
				rows: [
					{ id: 'a1', created_at: now - 80 * 86400 },
					{ id: 'a2', created_at: now - 80 * 86400 },
					{ id: 'a3', created_at: now - 10 * 86400 },
					{ id: 'a4', created_at: now - 40 * 86400 }
				],
				stats: {
					a1: { chat_uses: 10, answer_uses: 10, discuss_uses: 1, total_uses: 21, last_used_at: now - 2 * 86400 },
					a2: { chat_uses: 1, answer_uses: 0, discuss_uses: 0, total_uses: 1, last_used_at: now - 60 * 86400 },
					a3: { chat_uses: 2, answer_uses: 0, discuss_uses: 0, total_uses: 2, last_used_at: now - 86400 }
				},
				ready: true
			}
		});
		await sleep();

		expect(target.querySelector('[data-halo-dex-lit]')?.textContent).toContain('3 / 4');
		const claimBtn = target.querySelector('[data-halo-dex-claim]') as HTMLButtonElement;
		expect(claimBtn?.textContent).toContain('40');
		claimBtn.click();
		await sleep();
		expect(target.querySelector('[data-halo-dex-claim]')).toBeFalsy();
	});
});

describe('#378 RenderBay darkroom developing & flip-card cover', () => {
	it('shows darkroom stage while rendering, covers on ready when flip toggle is on, and flips open on tap', async () => {
		const target = document.createElement('div');
		document.body.appendChild(target);
		app = new RenderBay({
			target,
			props: {
				items: [{ state: 'rendering' }],
				waited: 24,
				develop: true
			},
			context: i18nCtx()
		});
		await sleep();

		expect(target.querySelector('[data-darkroom-chamber="1"]')?.textContent).toContain('暗房显影 · 显影');
		expect(target.querySelector('[data-darkroom-chamber="1"]')?.textContent).toContain('已等 24s');

		const checkbox = target.querySelector('[data-halo-darkroom-flip-toggle]') as HTMLInputElement;
		checkbox.checked = true;
		checkbox.dispatchEvent(new Event('change'));
		await sleep();

		app.$set({ items: [{ state: 'ready' }] });
		await sleep();

		const cardBack = target.querySelector('[data-darkroom-card-back="1"]') as HTMLButtonElement;
		expect(cardBack).toBeTruthy();
		expect(target.querySelector('[data-halo-darkroom-reveal-all]')).toBeTruthy();

		cardBack.click();
		await sleep();
		expect(target.querySelector('[data-darkroom-card-back="1"]')).toBeFalsy();
		expect(target.querySelector('[data-render-slot-actions]')).toBeTruthy();
	});
});
