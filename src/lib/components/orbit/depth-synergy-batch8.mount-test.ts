/* eslint-disable @typescript-eslint/no-explicit-any -- domino DOM is untyped */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');

const api = vi.hoisted(() => ({
	getOrbitState: vi.fn(),
	saveOrbitState: vi.fn(),
	getRunnerVoyages: vi.fn()
}));
const imgDef = vi.hoisted(() => ({
	getImageDefaultModelBrief: vi.fn(async () => ({ model: 'other' })),
	setImageDefaultModel: vi.fn(async () => ({}))
}));
vi.mock('$lib/apis/hermes', () => api);
vi.mock('$lib/apis/image-default-model', () => imgDef);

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
		n: { 'wish.done': 7 },
		lo: {},
		own: ['lic.2026-11', 'lic.2026-12'],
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

describe('星港第八批深化：DOM 挂载核验', () => {
	it('sweeps remaining FlightExpedition stops safely and claims full-clear survey bonus', async () => {
		const { openSave, save } = await import('./save');
		await openSave('u-b8');
		const { default: FlightExpedition } = await import('./FlightExpedition.svelte');
		app = new FlightExpedition({
			target: document.body,
			props: { runId: 'exp-b8', agent: 'officlaude', step: 35, open: true }
		});
		await waitFor(() => q('[data-halo-exp-sweep]'));
		q('[data-halo-exp-sweep]').click();
		await waitFor(() => q('[data-halo-exp-clear-btn]'));

		const { get } = await import('svelte/store');
		const before = get(save).n['coin.in'] ?? 0;
		q('[data-halo-exp-clear-btn]').click();
		await waitFor(() => q('[data-halo-exp-clear]'));
		expect(get(save).n['coin.in']).toBe(before + 40);
		expect(get(save).n['shard.in'] ?? 0).toBeGreaterThanOrEqual(2);
	});

	it('renders YardWish 5-slot progress meter and batch claims all completed wishes', async () => {
		const { openSave, change } = await import('./save');
		const { writeWishes } = await import('./city-data');
		await openSave('u-b8');
		change((s) => {
			writeWishes(s, [
				{ who: 0, kind: 'count', a: 'lamp', b: '', need: 1, base: 0 },
				{ who: 1, kind: 'count', a: 'lamp', b: '', need: 1, base: 0 },
				{ who: 2, kind: 'count', a: 'pond', b: '', need: 2, base: 0 }
			]);
		});
		const onGive = vi.fn();
		const { default: YardWish } = await import('./YardWish.svelte');
		app = new YardWish({
			target: document.body,
			props: {
				items: [{ id: 'it1', kind: 'lamp', x: 1, y: 1 }] as any,
				onGive,
				onSwap: vi.fn(),
				onDo: vi.fn()
			}
		});
		await waitFor(() => q('[data-halo-wish-progress]') && q('[data-halo-wish-all]'));
		expect(q('[data-halo-wish-progress]')?.textContent).toContain('累计 7 个');
		q('[data-halo-wish-all]').click();
		expect(onGive.mock.calls.map((c) => c[0])).toEqual([0, 1]);
	});

	it('renders PilotLicenseBar top-3 fleet shares and stamped history months', async () => {
		localStorage.setItem('halo.play.open.pilot-license-bar', '1');
		const { default: PilotLicenseBar } = await import('./PilotLicenseBar.svelte');
		app = new PilotLicenseBar({
			target: document.body,
			props: {
				owner: 'u-b8',
				messageCount: 150,
				totalTokens: 500_000,
				models: [
					{ model: 'claude-4', message_count: 90, total_tokens: 300_000 },
					{ model: 'gpt-4o', message_count: 60, total_tokens: 200_000 }
				]
			}
		});
		await waitFor(() => q('[data-halo-pl-fleet]') && q('[data-halo-pl-stamps]'));
		expect(q('[data-halo-pl-fleet]')?.textContent).toContain('claude-4 60%');
		expect(q('[data-halo-pl-stamps]')?.textContent).toContain('2026-12');
	});

	it('renders BlindPick and BlindVote unified win-rate and favourite badges', async () => {
		const { countPick } = await import('./blind');
		const s: any = { n: {}, lo: {}, own: [], day: {}, pref: { mute: true }, doc: {}, at: 1 };
		for (let i = 0; i < 8; i++) {
			countPick(s, 'i', ['img-a', 'img-b'], i < 7 ? 'img-a' : 'img-b');
			countPick(s, 'd', ['mod-a', 'mod-b'], i < 7 ? 'mod-a' : 'mod-b');
		}
		api.getOrbitState.mockResolvedValue(s);

		const { default: BlindPick } = await import('./BlindPick.svelte');
		app = new BlindPick({
			target: document.body,
			props: {
				owner: 'u-b8',
				row: 'img-row-8',
				end: 0,
				settled: true,
				shown: [
					{ slot: 0, value: 'img-a', label: '画师甲' },
					{ slot: 1, value: 'img-b', label: '画师乙' }
				]
			}
		});
		await waitFor(() => q('[data-halo-blind-rate]') && q('[data-halo-blind-fav]'));
		expect(q('[data-halo-blind-rate]')?.textContent).toContain('88%');
		expect(q('[data-halo-blind-fav]')?.textContent).toContain('本命常胜');

		app.$destroy();
		document.body.innerHTML = '';

		const { default: BlindVote } = await import('./BlindVote.svelte');
		app = new BlindVote({
			target: document.body,
			props: {
				owner: 'u-b8',
				ask: {
					id: 'disc-b8',
					seats: [
						{ id: 's1', model: 'mod-a', label: '甲模型', name: '甲模型' },
						{ id: 's2', model: 'mod-b', label: '乙模型', name: '乙模型' }
					],
					turns: [],
					conclusion: { status: 'done', best: 's1' }
				} as any,
				note: { pick: 's1', at: Date.now() } as any
			}
		});
		await waitFor(() => q('[data-halo-vote-rate]') && q('[data-halo-vote-fav]'));
		expect(q('[data-halo-vote-rate]')?.textContent).toContain('胜率');
		expect(q('[data-halo-vote-fav]')?.textContent).toContain('本命常胜');
	});
});
