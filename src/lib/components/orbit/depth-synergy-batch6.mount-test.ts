/* eslint-disable @typescript-eslint/no-explicit-any -- domino DOM is untyped */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');

const api = vi.hoisted(() => ({
	getOrbitState: vi.fn(),
	saveOrbitState: vi.fn(),
	getRunnerVoyages: vi.fn()
}));
const studio = vi.hoisted(() => ({
	replyVideoTask: vi.fn()
}));
const notesSync = vi.hoisted(() => ({
	shareNotes: vi.fn(() => ({
		read: () => ({ rows: [] }),
		sync: vi.fn(async () => {}),
		edit: vi.fn(),
		close: vi.fn()
	})),
	putChanges: vi.fn()
}));
vi.mock('$lib/apis/hermes', () => api);
vi.mock('$lib/apis/video-studio', () => studio);
vi.mock('$lib/utils/video-notes-sync', () => notesSync);
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor(check: () => unknown, timeoutMs = 4000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (check()) return;
		await sleep(20);
	}
}

let app: any;
const q = (selector: string) => document.querySelector(selector) as any;

beforeEach(() => {
	const g = globalThis as any;
	g.localStorage.clear?.();
	g.localStorage.token = 'tok';
	api.getOrbitState.mockReset().mockResolvedValue({
		n: { 'why.sub': 3, 'bingo.cards': 10, 'bingo.caught': 2 },
		lo: {},
		own: [],
		day: {},
		pref: { mute: true },
		doc: {},
		at: 1
	});
	api.saveOrbitState.mockReset().mockImplementation(async (_t: string, s: unknown) => s);
	api.getRunnerVoyages.mockReset().mockResolvedValue({ live: true, voyages: [] });
});

afterEach(async () => {
	app?.$destroy();
	document.body.innerHTML = '';
	const { closeSave } = await import('./save');
	closeSave();
});

describe('星港第六批深化：DOM 挂载核验', () => {
	it('renders StarMap exploration progress and opens planet detail card on tap', async () => {
		const { default: StarMap } = await import('./StarMap.svelte');
		app = new StarMap({
			target: document.body,
			props: {
				owner: 'u-b6',
				runId: 'sr-1',
				questions: [
					{ id: 'q1', title: '架构对比', text: '', status: 'done', sources: [1, 2], findings: 3, missing: [] },
					{ id: 'q2', title: '性能实测', text: '', status: 'thin', sources: [3], findings: 1, missing: ['真机耗时'] }
				] as any
			}
		});
		await waitFor(() => q('[data-halo-star-progress]'));
		expect(q('[data-halo-star-progress]')?.textContent).toContain('星图探索 1/2');
		expect(q('[data-halo-star-progress]')?.textContent).toContain('50%');

		q('[data-halo-star-planet="q2"]').click();
		await waitFor(() => q('[data-halo-star-detail]'));
		expect(q('[data-halo-star-detail]')?.textContent).toContain('真机耗时');
	});

	it('renders TaskBingo pass-ready helper and cumulative inspector rank badge', async () => {
		const { default: TaskBingo } = await import('./TaskBingo.svelte');
		app = new TaskBingo({
			target: document.body,
			props: {
				runId: 'rb-6',
				agent: 'codex',
				owner: 'u-b6',
				open: true,
				prompt: '适配折叠屏，补充单测验证',
				reportText: '已完成折叠屏双列布局适配，并补充了单测验证全部通过。'
			}
		});
		await waitFor(() => q('[data-halo-bingo-card]'));
		// pressing one button is no checking: the first one is looked at by hand
		expect(q('[data-halo-bingo-pass-ready]')).toBeFalsy();
		q('[data-halo-bingo-card]').click();
		await sleep(15);
		q('[data-halo-bingo-mark$=":pass"]').click();
		await waitFor(() => q('[data-halo-bingo-pass-ready]'));
		q('[data-halo-bingo-pass-ready]').click();
		await waitFor(() => q('[data-halo-bingo-memorial]'));
		expect(q('[data-halo-bingo-inspector]')?.textContent).toContain('认真核对员');
	});

	it('renders VideoHunt rewind-3s button, eagle-eye grade pill, and historical habits', async () => {
		const { default: VideoHunt } = await import('./VideoHunt.svelte');
		const listeners = new Map<string, Array<() => void>>();
		const player: any = {
			currentTime: 10,
			duration: 60,
			paused: false,
			seeking: false,
			videoWidth: 1280,
			videoHeight: 720,
			play: vi.fn(async () => {}),
			pause: vi.fn(),
			addEventListener: (k: string, fn: () => void) => listeners.set(k, [...(listeners.get(k) ?? []), fn]),
			removeEventListener: vi.fn()
		};
		app = new VideoHunt({
			target: document.body,
			props: {
				owner: 'u-b6',
				video: { fileId: 'vf1', name: '横版.mp4', title: '横版' } as any,
				task: {
					chatId: 'c6',
					messageId: 'm6',
					state: 'done',
					round: 1,
					review: {
						fileIds: ['vf1'],
						findings: [{ at: 7, end: 9, text: '字幕错别字', sure: true, version: '横版' }]
					}
				} as any,
				player
			}
		});
		await waitFor(() => q('[data-halo-hunt-rewind]'));
		player.currentTime = 10;
		q('[data-halo-hunt-rewind]').click();
		expect(player.currentTime).toBe(7);

		q('[data-halo-hunt-press]').click();
		await sleep(15);
		const directBtn = Array.from(document.querySelectorAll('button')).find((b: any) => b.textContent?.includes('直接看答案')) as any;
		directBtn.click();
		await waitFor(() => q('[data-halo-hunt-grade]'));
		expect(q('[data-halo-hunt-grade]')?.textContent).toContain('S 级');
		expect(q('[data-halo-hunt-habits]')?.textContent).toContain('字幕错');
	});

	it('renders InspirationBlindBox card lock + partial reroll and category filter', async () => {
		const { default: InspirationBlindBox } = await import('./InspirationBlindBox.svelte');
		const items = [
			{ id: 'i1', title: '海港海报', category: '海报', subcategory: '', width: 100, height: 100, prompt: 'p1', negative: '', needs_reference: false, has_blanks: true, thumb: '/1.png' },
			{ id: 'i2', title: '星际海报', category: '海报', subcategory: '', width: 100, height: 100, prompt: 'p2', negative: '', needs_reference: false, has_blanks: false, thumb: '/2.png' },
			{ id: 'i3', title: '复古海报', category: '海报', subcategory: '', width: 100, height: 100, prompt: 'p3', negative: '', needs_reference: false, has_blanks: false, thumb: '/3.png' },
			{ id: 'i4', title: '水彩猫', category: '插画', subcategory: '', width: 100, height: 100, prompt: 'p4', negative: '', needs_reference: true, has_blanks: false, thumb: '/4.png' },
			{ id: 'i5', title: '赛博城', category: '插画', subcategory: '', width: 100, height: 100, prompt: 'p5', negative: '', needs_reference: false, has_blanks: false, thumb: '/5.png' },
			{ id: 'i6', title: '月夜船', category: '插画', subcategory: '', width: 100, height: 100, prompt: 'p6', negative: '', needs_reference: false, has_blanks: false, thumb: '/6.png' }
		];
		app = new InspirationBlindBox({ target: document.body, props: { owner: 'u-b6', items, onUse: vi.fn() } });
		await waitFor(() => q('[data-halo-insp-toggle]'));
		q('[data-halo-insp-toggle]').click();
		await waitFor(() => q('[data-halo-insp-cats]') && q('[data-halo-insp-lock]'));

		const firstLock = q('[data-halo-insp-lock]');
		const lockedId = firstLock.getAttribute('data-halo-insp-lock');
		const dealt = () => Array.from(document.querySelectorAll('[data-halo-insp-pick]')).map((b) => b.getAttribute('data-halo-insp-pick'));
		const before = dealt();
		firstLock.click();
		await sleep(15);
		// locking a card changes nothing on the table
		expect(dealt()).toEqual(before);
		expect(q('[data-halo-insp-redraw]')?.textContent).toContain('重摇其余 2 张');

		q('[data-halo-insp-redraw]').click();
		await sleep(15);
		expect(dealt()[0]).toBe(lockedId);
		expect(dealt().slice(1).some((id) => before.includes(id))).toBe(false);
	});

	it('renders ChatBlindBar personal win-rate pill and favourite badge', async () => {
		const { countPick } = await import('./blind');
		const s: any = { n: {}, lo: {}, own: [], day: {}, pref: { mute: true }, doc: {}, at: 1 };
		for (let i = 0; i < 8; i++) countPick(s, 'd', ['claude-4', 'gpt-4o'], i < 7 ? 'claude-4' : 'gpt-4o');
		api.getOrbitState.mockResolvedValue(s);

		const { default: ChatBlindBar } = await import('./ChatBlindBar.svelte');
		app = new ChatBlindBar({
			target: document.body,
			props: {
				owner: 'u-b6',
				rowId: 'row-b6',
				pickedId: 'm1',
				items: [
					{ id: 'm1', model: 'claude-4', label: 'Claude' },
					{ id: 'm2', model: 'gpt-4o', label: 'GPT' }
				]
			}
		});
		await waitFor(() => q('[data-halo-chat-blind-rate]') && q('[data-halo-chat-blind-fav]'));
		expect(q('[data-halo-chat-blind-rate]')?.textContent).toContain('胜率');
		expect(q('[data-halo-chat-blind-fav]')?.textContent).toContain('本命常胜');
	});
});
