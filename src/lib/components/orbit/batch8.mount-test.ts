// Mount tests for 玩法融入正事第八批:
// PrepPolishBar, ToolChainBar, ArchiveDigBar, RadioDeckBar,
// PilotLicenseBar, PromptDeckBar, and Taste integration.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComponentType, SvelteComponent } from 'svelte';
import { get } from 'svelte/store';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');

const nav = vi.hoisted(() => ({ goto: vi.fn() }));
vi.mock('$app/navigation', () => nav);
vi.mock('svelte-sonner', () => ({
	toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }
}));

const clipboard = vi.hoisted(() => ({ copyToClipboard: vi.fn<[string], Promise<boolean>>(async () => true) }));
vi.mock('$lib/utils/clipboard', () => ({
	copyToClipboard: clipboard.copyToClipboard
}));

const hermesApi = vi.hoisted(() => ({
	getOrbitState: vi.fn(async () => ({ n: { 'coin.in': 600 }, lo: {}, own: [], day: {}, pref: {}, doc: {}, at: 0 })),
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

const callApi = vi.hoisted(() => ({
	getCallNotes: vi.fn<any[], Promise<unknown>>(async () => ({
		agreed: [{ text: '周五之前发', line: 2 }],
		todo: [{ text: '把发票发给老王', line: 1 }, { text: '定会议室', line: null }],
		open: [{ text: '会议室用三楼还是五楼', line: 3 }]
	}))
}));
vi.mock('$lib/apis/call-notes', () => callApi);
const notesApi = vi.hoisted(() => ({
	createNewNote: vi.fn<any[], Promise<unknown>>(async (_t, form) => ({ id: 'note-1', title: 't', content: form.content, meta: { version: 1 } })),
	updateNoteById: vi.fn<any[], Promise<unknown>>(async (_t, id, form) => ({ id, title: 't', content: form.content, meta: { version: 2 } }))
}));
vi.mock('$lib/apis/notes', async (original) => ({ ...((await original()) as object), ...notesApi }));

const useApi = vi.hoisted(() => ({ getSaid: vi.fn<any[], Promise<unknown[]>>(async () => []), markPromptUsed: vi.fn() }));
vi.mock('$lib/apis/prompts/use', () => useApi);
const promptsApi = vi.hoisted(() => ({
	createNewPrompt: vi.fn<any[], Promise<unknown>>(async () => ({ id: 'new' })),
	deletePromptById: vi.fn<any[], Promise<unknown>>(async () => true)
}));
vi.mock('$lib/apis/prompts', async (original) => ({ ...((await original()) as object), ...promptsApi }));

const sleep = (ms = 35) => new Promise((r) => setTimeout(r, ms));

let stores: typeof import('$lib/stores');
let saveMod: typeof import('./save');
let PrepPolishBar: ComponentType;
let ToolChainBar: ComponentType;
let ArchiveDigBar: ComponentType;
let RadioDeckBar: ComponentType;
let PilotLicenseBar: ComponentType;
let PromptDeckBar: ComponentType;
let Taste: ComponentType;
let app: SvelteComponent | null = null;

beforeAll(async () => {
	stores = await import('$lib/stores');
	saveMod = await import('./save');
	PrepPolishBar = (await import('./PrepPolishBar.svelte')).default;
	ToolChainBar = (await import('./ToolChainBar.svelte')).default;
	ArchiveDigBar = (await import('./ArchiveDigBar.svelte')).default;
	RadioDeckBar = (await import('./RadioDeckBar.svelte')).default;
	PilotLicenseBar = (await import('./PilotLicenseBar.svelte')).default;
	PromptDeckBar = (await import('./PromptDeckBar.svelte')).default;
	Taste = (await import('./Taste.svelte')).default;
}, 120000);

beforeEach(() => {
	localStorage.clear();
	sessionStorage.clear();
	localStorage.setItem('halo.play.open.pilot-license-bar', '1');
	localStorage.token = 'tok';
	stores.user.set({ id: 'batch8-u', role: 'admin', name: 'Tester' } as never);
	stores.settings.set({ playLayer: true } as never);
	stores.config.set({ features: { enable_agent_teams: true, enable_image_generation: true } } as never);
	stores.models.set([{ id: 'm-gpt', name: 'GPT-5' }] as never);
	saveMod.save.set({ n: { 'coin.in': 600 }, lo: {}, own: [], day: {}, pref: {}, doc: {}, at: 0 });
	nav.goto.mockReset();
	clipboard.copyToClipboard.mockClear();
});

afterEach(() => {
	app?.$destroy();
	app = null;
	document.body.innerHTML = '';
});

const q = <T extends Element = HTMLElement>(sel: string) => document.querySelector(sel) as unknown as T;

describe('batch 8 mount tests', () => {
	it('PrepPolishBar tracks live prep steps then lets the user rate and claim coins', async () => {
		const onUndo = vi.fn();
		app = new PrepPolishBar({
			target: document.body,
			props: {
				running: true,
				steps: [
					{ key: '1', label: '分析需求', status: 'done' },
					{ key: '2', label: '联网查证', status: 'running' }
				],
				crewText: 'Claude 写 · Codex 复核',
				result: null,
				model: 'gpt',
				owner: 'batch8-u',
				onUndo
			}
		});
		await sleep();
		expect(q('[data-halo-prep-polish]')?.getAttribute('data-halo-prep-polish')).toBe('running');

		app.$set({
			running: false,
			result: {
				prompt: '水墨仙侠海报',
				sources: [{ url: 'https://example.com' }],
				review: { by: 'Codex', verdict: 'pass', applied: false, issues: [] }
			}
		});
		await sleep(20);
		q<HTMLButtonElement>('[data-halo-pp-rate="accept"]').click();
		await sleep(15);
		expect(q('[data-halo-pp-done]')?.textContent).toContain('+30 星币');
		expect(onUndo).not.toHaveBeenCalled();
	});

	it('ToolChainBar summarizes multi-step tool calls, copies retry triage, and signs off', async () => {
		app = new ToolChainBar({
			target: document.body,
			props: {
				groupId: 'tg-1',
				calls: [
					{ name: 'terminal', state: 'done', preview: 'git status' },
					{ name: 'terminal', state: 'error', preview: 'pytest' },
					{ name: 'read_file', state: 'done', preview: 'main.py' }
				],
				owner: 'batch8-u'
			}
		});
		await sleep();
		expect(q('[data-halo-tool-chain]')?.getAttribute('data-halo-tool-chain')).toBe('warn');

		const filled: string[] = [];
		const onFill = (e: Event) => filled.push((e as CustomEvent).detail.prompt);
		window.addEventListener('chat:set-input', onFill);
		q<HTMLButtonElement>('[data-halo-tl-copy]').click();
		window.removeEventListener('chat:set-input', onFill);
		await sleep(15);
		expect(filled).toHaveLength(1);
		expect(filled[0]).toContain('pytest');
		expect(q('[data-halo-tl-done]')?.textContent).toContain('+25 星币');
	});

	it('asks nothing and pays nothing for a chain that went well, and stays away once told to', async () => {
		const calls = [
			{ name: 'terminal', state: 'done', preview: 'git status' },
			{ name: 'read_file', state: 'done', preview: 'main.py' }
		];
		app = new ToolChainBar({ target: document.body, props: { groupId: 'tg-2', calls, owner: 'batch8-u' } });
		await sleep();
		expect(q('[data-halo-tool-chain="ok"]')).toBeTruthy();
		expect(q('[data-halo-tool-chain] .is-gold')).toBeFalsy();
		q<HTMLButtonElement>('[data-halo-play-off="tool-chain"]').click();
		await sleep(15);
		expect(q('[data-halo-tool-chain]')).toBeFalsy();
		app.$destroy();
		app = new Taste({ target: document.body, props: { leave: vi.fn() } });
		await sleep();
		expect(q('[data-halo-taste-off]')?.textContent).toContain('机舱工具连招仪');
		q<HTMLButtonElement>('[data-halo-taste-off] button').click();
		await sleep(15);
		expect(q('[data-halo-taste-off]')).toBeFalsy();
	});

	it('ArchiveDigBar unearths an archived chat and invokes explicit restore callback', async () => {
		const onRestore = vi.fn();
		app = new ArchiveDigBar({
			target: document.body,
			props: {
				chats: [
					{ id: 'arc-1', title: '去年的架构笔记', created_at: Date.UTC(2026, 2, 10) / 1000 },
					{ id: 'arc-2', title: '星港数值调优', created_at: Date.UTC(2027, 0, 1) / 1000 }
				],
				total: 1195,
				owner: 'batch8-u',
				onRestore
			}
		});
		await sleep();
		expect(q('[data-halo-archive-dig]')?.textContent).toContain('传奇深空星库');

		q<HTMLButtonElement>('[data-halo-ad-dig]').click();
		await sleep(15);
		expect(q('[data-halo-ad-relic]')).toBeTruthy();

		q<HTMLButtonElement>('[data-halo-ad-restore]').click();
		await sleep(15);
		expect(onRestore).toHaveBeenCalledTimes(1);
		expect(q('[data-halo-ad-done]')?.textContent).toContain('+30 星币');
	});

	it('RadioDeckBar shows the band during a call, and rewinds its tape only afterwards', async () => {
		const lines = [
			{ id: 4, role: 'user', text: '周五之前要把发票发给老王，别忘了带上合同编号' },
			{ id: 5, role: 'assistant', text: '好的，周五之前发，我记下了合同编号' },
			{ id: 7, role: 'user', text: '会议室的事还没定，是用三楼还是五楼' },
			{ id: 8, role: 'user', text: '那就先这样，回头再说' }
		];
		const onJump = vi.fn();
		const onLeave = vi.fn(async () => undefined);
		app = new RadioDeckBar({
			target: document.body,
			props: { sessionKey: 'live-100', status: 'listening', active: true, level: 0.45, elapsedSec: 68, lines, jobsTotal: 1, jobsDone: 1, owner: 'batch8-u', model: 'm-gpt', onJump, onLeave }
		});
		await sleep();
		expect(q('[data-halo-radio-deck]')?.getAttribute('data-halo-radio-deck')).toBe('RX-72.4');
		expect(q('[data-halo-rd-bars]')?.getAttribute('data-halo-rd-bars')).toBe('4');
		expect(q('[data-halo-rd-rewind]')).toBeFalsy();

		app.$set({ status: 'ended', active: false });
		await sleep(15);
		expect(callApi.getCallNotes).not.toHaveBeenCalled();
		q<HTMLButtonElement>('[data-halo-rd-rewind]').click();
		await sleep(15);
		expect(callApi.getCallNotes).toHaveBeenCalledTimes(1);
		expect(callApi.getCallNotes.mock.calls[0].slice(0, 2)).toEqual(['tok', 'm-gpt']);
		expect(q('[data-halo-rd-done]')?.textContent).toContain('+35 星币');

		// back to the very words, by the id of the line on screen
		q<HTMLButtonElement>('[data-halo-rd-part="open"] button').click();
		expect(onJump).toHaveBeenCalledWith(7);

		// written down twice: one private note that grows
		const write = () => [...document.querySelectorAll<HTMLButtonElement>('[data-halo-rd-part="todo"] button')].find((b) => b.textContent === '记进日志');
		write()!.click();
		await sleep(15);
		write()!.click();
		await sleep(15);
		expect(write()).toBeFalsy();
		expect(notesApi.createNewNote).toHaveBeenCalledTimes(1);
		expect(notesApi.createNewNote.mock.calls[0][1]).toMatchObject({ content: '- [ ] 把发票发给老王', access_control: {} });
		expect(notesApi.updateNoteById.mock.calls[0].slice(1)).toEqual(['note-1', { title: 't', content: '- [ ] 把发票发给老王\n- [ ] 定会议室', expected_version: 1 }]);

		q<HTMLButtonElement>('[data-halo-rd-copy]').click();
		await sleep(15);
		expect(clipboard.copyToClipboard.mock.calls[0][0]).toContain('01:08');
		expect(clipboard.copyToClipboard.mock.calls[0][0]).toContain('- [ ] 把发票发给老王');

		[...document.querySelectorAll<HTMLButtonElement>('[data-halo-rd-part="todo"] button')].find((b) => b.textContent === '派出去')!.click();
		await sleep(15);
		q<HTMLButtonElement>('[data-halo-rd-send]').click();
		await sleep(15);
		expect(onLeave).toHaveBeenCalled();
		expect(nav.goto).toHaveBeenCalledWith('/');
		expect(JSON.parse(sessionStorage.getItem('halo.handoff')!)).toMatchObject({ to: 'chat', send: false });
		expect(JSON.parse(sessionStorage.getItem('halo.handoff')!).text).toContain('把发票发给老王');
	});

	it('leaves no tape behind a short call', async () => {
		app = new RadioDeckBar({
			target: document.body,
			props: { sessionKey: 'live-101', status: 'ended', active: false, lines: [{ id: 1, role: 'user', text: '几点了' }], owner: 'batch8-u' }
		});
		await sleep();
		expect(q('[data-halo-radio-deck]')).toBeFalsy();
	});

	it('PilotLicenseBar evaluates 30-day usage, copies monthly card, and stamps once per month', async () => {
		app = new PilotLicenseBar({
			target: document.body,
			props: {
				messageCount: 160,
				totalTokens: 1_800_000,
				models: [{ model: 'hermes', message_count: 140, total_tokens: 1_500_000 }],
				resolveName: () => 'Hermes Agent',
				owner: 'batch8-u'
			}
		});
		await sleep();
		expect(q('[data-halo-pilot-license]')?.getAttribute('data-halo-pilot-license')).toBe('lv-3');

		q<HTMLButtonElement>('[data-halo-pl-copy]').click();
		await sleep(15);
		expect(clipboard.copyToClipboard).toHaveBeenCalledTimes(1);
		expect(clipboard.copyToClipboard.mock.calls[0][0]).toContain('深空机长');

		expect(q('[data-halo-pilot-license] .is-gold')).toBeFalsy();
		const { get } = await import('svelte/store');
		expect(get(saveMod.save).n['license.max_lv']).toBe(3);
	});

	it('PromptDeckBar plays a drawn card into a new chat, with what was filled in', async () => {
		app = new PromptDeckBar({
			target: document.body,
			props: {
				prompts: [
					{ id: 'p1', user_id: 'batch8-u', name: '故障定位', command: '/debug', content: '分析 {{日志}} 根因', is_active: true, attachments: [{ id: 'f1', name: 'a.log', mime: 'text/plain' }] }
				],
				owner: 'batch8-u'
			}
		});
		await sleep();
		q<HTMLButtonElement>('[data-halo-pd-draw]').click();
		await sleep(15);
		const input = q<HTMLInputElement>('[data-halo-pd-card="p1"] input');
		input.value = 'nginx 起不来';
		input.dispatchEvent(new Event('input'));
		await sleep(15);
		q<HTMLButtonElement>('[data-halo-pd-play]').click();
		await sleep(15);
		expect(JSON.parse(sessionStorage.getItem('halo.handoff')!)).toMatchObject({ to: 'chat', text: '分析 nginx 起不来 根因', files: [{ id: 'f1', type: 'file' }], send: false });
		expect(useApi.markPromptUsed).toHaveBeenCalledWith('tok', 'p1');
		expect(nav.goto).toHaveBeenCalledWith('/');
		expect(saveMod.num(get(saveMod.save), 'perk.deck')).toBe(1);
	});

	it('PromptDeckBar casts what one keeps typing, and melts an old card only when told twice', async () => {
		useApi.getSaid.mockResolvedValueOnce([
			{ text: '合并上线 按发布流程', count: 5, at: 1, opening: false },
			{ text: '翻译成英文并润色', count: 4, at: 1, opening: true }
		]);
		const day = Math.floor(Date.now() / 86400_000);
		saveMod.save.set({ n: { 'deck.since': day - 40 }, lo: {}, own: [], day: {}, pref: {}, doc: {}, at: 0 });
		hermesApi.getOrbitState.mockResolvedValueOnce({ n: { 'deck.since': day - 40 } as never, lo: {}, own: [], day: {}, pref: {}, doc: {}, at: 0 });
		const old = Math.floor(Date.now() / 1000) - 50 * 86400;
		const onChanged = vi.fn();
		app = new PromptDeckBar({
			target: document.body,
			props: {
				owner: 'batch8-u',
				onChanged,
				prompts: [
					{ id: 'old', user_id: 'batch8-u', name: '旧的', content: 'x', updated_at: old },
					{ id: 'played', user_id: 'batch8-u', name: '在用', content: 'x', updated_at: old, meta: { used: { n: 2, at: Math.floor(Date.now() / 1000) } } },
					{ id: 'theirs', user_id: 'someone', name: '别人的', content: 'x', updated_at: old }
				]
			}
		});
		await sleep();
		const rows = () => [...document.querySelectorAll('[data-halo-pd-said]')];
		expect(rows().map((row) => row.textContent)).toEqual([expect.stringContaining('打了 5 次'), expect.stringContaining('打了 4 次')]);
		Array.from(rows()[1].querySelectorAll('button')).find((b) => b.textContent === '铸成提示词')!.click();
		await sleep(15);
		expect(promptsApi.createNewPrompt).toHaveBeenCalledWith('tok', { name: '翻译成英文并润色', content: '翻译成英文并润色：\n', access_control: {} });
		expect(onChanged).toHaveBeenCalledTimes(1);
		expect(rows()).toHaveLength(1);

		const stale = q('[data-halo-pd-stale]');
		expect(stale.textContent).toContain('待回炉 1 张');
		const melt = () => Array.from(q('[data-halo-pd-stale]').querySelectorAll('button')).find((b) => /删掉/.test(b.textContent ?? ''))!;
		melt().click();
		await sleep(15);
		expect(promptsApi.deletePromptById).not.toHaveBeenCalled();
		melt().click();
		await sleep(15);
		expect(promptsApi.deletePromptById).toHaveBeenCalledWith('tok', 'old');
	});

	it('Taste renders all 6 batch 8 ops stats and play cards', async () => {
		saveMod.save.set({
			n: {
				'coin.in': 900,
				'perk.prep': 4,
				'prep.accept': 3,
				'perk.chain': 3,
				'chain.steps': 18,
				'perk.digchat': 2,
				'digchat.recalled': 1,
				'perk.radio': 2,
				'radio.turns': 6,
				'perk.license': 1,
				'license.max_lv': 4,
				'perk.deck': 3
			},
			lo: {},
			own: [],
			day: {},
			pref: {},
			doc: {},
			at: 0
		});
		app = new Taste({ target: document.body, props: { leave: vi.fn() } });
		await sleep();
		const ops = q('[data-halo-taste-played]')?.textContent || '';
		expect(ops).toContain('剧本与配方打磨台');
		expect(ops).toContain('机舱工具连招');
		expect(ops).toContain('尘封星库考古');
		expect(ops).toContain('无线电对讲舱');
		expect(ops).toContain('星舰驾驶执照');
		expect(ops).toContain('指令卡组工坊');
		for (const id of [
			'prep-polish',
			'tool-chain',
			'archive-dig',
			'radio-deck',
			'pilot-license',
			'prompt-deck'
		]) {
			expect(q(`[data-halo-play="${id}"]`)).toBeTruthy();
		}
	});
});
