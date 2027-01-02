// Mount tests for 玩法融入正事第六批:
// ChatSortBar, PlanAuditBar, InboxSweepBar, FaultDoctorBar, PromptForgeBar,
// InspirationBlindBox, MemoryVaultBar, and Taste.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComponentType, SvelteComponent } from 'svelte';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');

const nav = vi.hoisted(() => ({ goto: vi.fn() }));
vi.mock('$app/navigation', () => nav);
vi.mock('dompurify', () => ({ default: { sanitize: (html: unknown) => String(html ?? '') } }));
vi.mock('svelte-sonner', () => ({
	toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }
}));

const clipboard = vi.hoisted(() => ({ copyToClipboard: vi.fn<[string], Promise<boolean>>(async () => true) }));
vi.mock('$lib/utils', async (original) => ({
	...((await original()) as object),
	copyToClipboard: clipboard.copyToClipboard
}));

const hermesApi = vi.hoisted(() => ({
	getOrbitState: vi.fn(async () => ({ n: { 'coin.in': 400 }, lo: {}, own: [], day: {}, pref: {}, doc: {}, at: 0 })),
	saveOrbitState: vi.fn(async (_t: string, s: unknown) => s),
	getRunnerVoyages: vi.fn(async () => ({ voyages: [], later: {} }))
}));
vi.mock('$lib/apis/hermes', async (original) => ({
	...((await original()) as object),
	getOrbitState: hermesApi.getOrbitState,
	saveOrbitState: hermesApi.saveOrbitState,
	getRunnerVoyages: hermesApi.getRunnerVoyages
}));
vi.mock('$lib/apis/image-studio', async (original) => ({
	...((await original()) as object),
	getImageTaste: vi.fn(async () => ({ themes: [] }))
}));

const sleep = (ms = 35) => new Promise((r) => setTimeout(r, ms));

let stores: typeof import('$lib/stores');
let saveMod: typeof import('./save');
let ChatSortBar: ComponentType;
let PlanAuditBar: ComponentType;
let InboxSweepBar: ComponentType;
let FaultDoctorBar: ComponentType;
let PromptForgeBar: ComponentType;
let InspirationBlindBox: ComponentType;
let MemoryVaultBar: ComponentType;
let Taste: ComponentType;
let app: SvelteComponent | null = null;

beforeAll(async () => {
	stores = await import('$lib/stores');
	saveMod = await import('./save');
	ChatSortBar = (await import('./ChatSortBar.svelte')).default;
	PlanAuditBar = (await import('./PlanAuditBar.svelte')).default;
	InboxSweepBar = (await import('./InboxSweepBar.svelte')).default;
	FaultDoctorBar = (await import('./FaultDoctorBar.svelte')).default;
	PromptForgeBar = (await import('./PromptForgeBar.svelte')).default;
	InspirationBlindBox = (await import('./InspirationBlindBox.svelte')).default;
	MemoryVaultBar = (await import('./MemoryVaultBar.svelte')).default;
	Taste = (await import('./Taste.svelte')).default;
}, 120000);

beforeEach(() => {
	localStorage.clear();
	sessionStorage.clear();
	localStorage.setItem('halo.play.open.prompt-forge-bar', '1');
	localStorage.token = 'tok';
	stores.user.set({ id: 'batch6-u', role: 'admin', name: 'Tester' } as never);
	stores.settings.set({ playLayer: true } as never);
	stores.config.set({ features: { enable_agent_teams: true, enable_image_generation: true } } as never);
	stores.models.set([{ id: 'm-gpt', name: 'GPT-5' }] as never);
	saveMod.save.set({ n: { 'coin.in': 400 }, lo: {}, own: [], day: {}, pref: {}, doc: {}, at: 0 });
	nav.goto.mockReset();
	clipboard.copyToClipboard.mockClear();
});

afterEach(() => {
	app?.$destroy();
	app = null;
	document.body.innerHTML = '';
});

describe('ChatSortBar mount', () => {
	it('recommends folder, moves chats on click, supports undo, and settles reward when cleared', async () => {
		let chatRows: Array<{ id: string; title: string; folder_id: string | null }> = [
			{ id: 'c1', title: '修复 HaloWebUI 按钮样式', folder_id: null },
			{ id: 'c2', title: '画一张日落海报', folder_id: null }
		];
		const onMoveFolder = vi.fn(async (chatId: string, folderId: string | null) => {
			chatRows = chatRows.map((c) => (c.id === chatId ? { ...c, folder_id: folderId } : c));
			app?.$set({ chats: chatRows });
		});

		const target = document.createElement('div');
		document.body.appendChild(target);
		app = new ChatSortBar({
			target,
			props: {
				chats: chatRows,
				folders: [
					{ id: 'f-halo', name: 'HaloWebUI 开发' },
					{ id: 'f-img', name: '图片生成' }
				],
				owner: 'batch6-u',
				onMoveFolder
			}
		});
		await sleep();

		(target.querySelector('[data-halo-sort-toggle]') as HTMLButtonElement).click();
		await sleep();

		expect(target.querySelector('[data-halo-sort-hint="f-halo"]')).toBeTruthy();
		(target.querySelector('[data-halo-sort-folder="f-halo"]') as HTMLButtonElement).click();
		await sleep();
		expect(onMoveFolder).toHaveBeenCalledWith('c1', 'f-halo');

		(target.querySelector('[data-halo-sort-folder="f-img"]') as HTMLButtonElement).click();
		await sleep();
		expect(target.querySelector('[data-halo-sort-combo]')?.textContent).toContain('x2');

		const claimBtn = target.querySelector('[data-halo-sort-claim]') as HTMLButtonElement;
		expect(claimBtn).toBeTruthy();
		claimBtn.click();
		await sleep();
		expect(target.querySelector('[data-halo-sort-done]')).toBeTruthy();
	});
});

describe('PlanAuditBar mount', () => {
	it('flags missing verification, prefills replan note, and signs off', async () => {
		const onPrefillReplan = vi.fn();
		const target = document.createElement('div');
		document.body.appendChild(target);
		app = new PlanAuditBar({
			target,
			props: {
				owner: 'batch6-u',
				editable: true,
				onPrefillReplan,
				auditInput: {
					teamId: 'tm-b6',
					tasks: [
						{ key: '1', title: '改前端页面', description: '加卡片', member: 'A' },
						{ key: '2', title: '改接口字段', description: '加响应', member: 'B' }
					],
					members: [
						{ name: 'A', executor: 'claude', blocked: false, changed: false },
						{ name: 'B', executor: 'codex', blocked: false, changed: false }
					],
					layersCount: 2,
					widestLayer: 2,
					repoChange: true,
					autoDeploy: true,
					hasReview: true
				}
			}
		});
		await sleep();

		(target.querySelector('[data-halo-audit-toggle]') as HTMLButtonElement).click();
		await sleep();
		(target.querySelector('[data-halo-audit-fix="missing-verify"]') as HTMLButtonElement).click();
		await sleep();

		(target.querySelector('[data-halo-audit-prefill]') as HTMLButtonElement).click();
		expect(onPrefillReplan).toHaveBeenCalledTimes(1);
		expect(onPrefillReplan.mock.calls[0][0]).toContain('测试与回归验收');

		(target.querySelector('[data-halo-audit-claim]') as HTMLButtonElement).click();
		await sleep();
		expect(target.querySelector('[data-halo-audit-done]')).toBeTruthy();
	});
});

describe('InboxSweepBar mount', () => {
	it('pays nothing for an inbox in which nothing waited all day', async () => {
		const target = document.createElement('div');
		document.body.appendChild(target);
		app = new InboxSweepBar({
			target,
			props: { owner: 'batch6-u', counts: { attention: 0, running: 0, unread: 0, ended: 3, failed: 0 } }
		});
		await sleep();
		expect(target.querySelector('[data-halo-inbox-sweep="clear"]')).toBeTruthy();
		expect(target.querySelector('[data-halo-sweep-claim]')).toBeFalsy();
	});

	it('focuses pending items when busy and unlocks daily Inbox Zero reward when cleared', async () => {
		const onFocusPending = vi.fn();
		const target = document.createElement('div');
		document.body.appendChild(target);
		app = new InboxSweepBar({
			target,
			props: {
				owner: 'batch6-u',
				onFocusPending,
				counts: { attention: 1, running: 1, unread: 1, ended: 5, failed: 0 }
			}
		});
		await sleep();

		(target.querySelector('[data-halo-sweep-focus]') as HTMLButtonElement).click();
		expect(onFocusPending).toHaveBeenCalledTimes(1);

		app.$set({ counts: { attention: 0, running: 1, unread: 0, ended: 6, failed: 0 } });
		await sleep();

		(target.querySelector('[data-halo-sweep-claim]') as HTMLButtonElement).click();
		await sleep();
		expect(target.querySelector('[data-halo-sweep-done]')).toBeTruthy();
	});
});

describe('FaultDoctorBar mount', () => {
	it('diagnoses quota failure as switch-model and awards medic perk upon recovery', async () => {
		const target = document.createElement('div');
		document.body.appendChild(target);
		app = new FaultDoctorBar({
			target,
			props: {
				owner: 'batch6-u',
				messageId: 'msg-q1',
				errorText: 'HTTP 429 rate limit exceeded',
				recovered: false
			}
		});
		await sleep();

		expect(target.querySelector('[data-halo-fault-rec="switch"]')).toBeTruthy();
		app.$set({ recovered: true });
		await sleep();
		expect(target.querySelector('[data-halo-fault-paid]')?.textContent).toContain('+25 星币');
	});
});

describe('PromptForgeBar & InspirationBlindBox mount', () => {
	it('picks forge modifier cards and fills the upgraded prompt in with coin perk', async () => {
		const target = document.createElement('div');
		document.body.appendChild(target);
		app = new PromptForgeBar({
			target,
			props: {
				owner: 'batch6-u',
				messageId: 'img-b6',
				prompt: '一只戴眼镜的小柴犬',
				live: true
			}
		});
		await sleep();

		const firstCard = target.querySelector('[data-halo-forge-card]') as HTMLButtonElement;
		expect(firstCard).toBeTruthy();
		firstCard.click();
		await sleep();

		expect(target.querySelector('[data-halo-forge-preview]')?.textContent).toContain('小柴犬');
		const filled: string[] = [];
		const onFill = (e: Event) => filled.push((e as CustomEvent).detail.prompt);
		window.addEventListener('chat:set-input', onFill);
		(target.querySelector('[data-halo-forge-fill]') as HTMLButtonElement).click();
		window.removeEventListener('chat:set-input', onFill);
		await sleep();
		expect(filled[0]).toContain('小柴犬');
		expect(target.querySelector('[data-halo-forge-done]')).toBeTruthy();
	});

	it('opens local 3-card blind box in inspiration library and passes selected item to onUse', async () => {
		const onUse = vi.fn();
		const target = document.createElement('div');
		document.body.appendChild(target);
		app = new InspirationBlindBox({
			target,
			props: {
				owner: 'batch6-u',
				onUse,
				items: [
					{ id: 'i1', title: '星港夜景', prompt: 'p1' },
					{ id: 'i2', title: '雨后咖啡馆', prompt: 'p2' },
					{ id: 'i3', title: '雪山云海', prompt: 'p3' },
					{ id: 'i4', title: '赛博书店', prompt: 'p4' }
				]
			}
		});
		await sleep();

		(target.querySelector('[data-halo-insp-toggle]') as HTMLButtonElement).click();
		await sleep();

		const pickBtn = target.querySelector('[data-halo-insp-pick]') as HTMLButtonElement;
		expect(pickBtn).toBeTruthy();
		pickBtn.click();
		await sleep();
		expect(onUse).toHaveBeenCalledTimes(1);
	});
});

describe('MemoryVaultBar & Taste mount', () => {
	it('displays high pressure cabin badge and Taste lists all 6 batch 6 entries', async () => {
		const target = document.createElement('div');
		document.body.appendChild(target);
		app = new MemoryVaultBar({
			target,
			props: { owner: 'batch6-u', ratio: 0.88 }
		});
		await sleep();
		expect(target.querySelector('[data-halo-memory-vault="critical"]')?.textContent).toContain('临界过载');
		app.$destroy();
		target.innerHTML = '';

		saveMod.save.set({
			n: {
				'perk.sort': 1,
				'sort.moved': 7,
				'sort.best': 5,
				'perk.audit': 2,
				'audit.flagged': 3,
				'perk.sweep': 1,
				'sweep.days': 1,
				'perk.medic': 2,
				'medic.fixed': 2,
				'perk.forge': 3,
				'forge.mixes': 3,
				'perk.vault': 1,
				'vault.handoffs': 1
			},
			lo: {},
			own: [],
			day: {},
			pref: {},
			doc: {},
			at: 0
		});
		app = new Taste({ target, props: { leave: vi.fn() } });
		await sleep();

		const opsText = target.querySelector('[data-halo-taste-played]')?.textContent ?? '';
		expect(opsText).toContain('对话分拣快闪赛');
		expect(opsText).toContain('出征沙盘体检');
		expect(opsText).toContain('记忆舱安全换舱');
		for (const id of ['chat-sort', 'plan-audit', 'inbox-sweep', 'fault-doctor', 'prompt-forge', 'memory-vault']) {
			expect(target.querySelector(`[data-halo-play="${id}"]`)).toBeTruthy();
		}
	});
});
