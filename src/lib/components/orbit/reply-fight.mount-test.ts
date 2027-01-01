/* eslint-disable @typescript-eslint/no-explicit-any -- the test DOM is untyped */
// 普通回答的小战斗: it waits for an answer that takes a while, follows what the message says, makes
// room when it is done, and stays away once folded up.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');

const api = vi.hoisted(() => ({ getOrbitState: vi.fn(), saveOrbitState: vi.fn() }));
vi.mock('$lib/apis/hermes', () => api);

const q = (selector: string) => document.querySelector(selector) as any;
let app: any;
beforeEach(async () => {
	vi.useFakeTimers();
	const g = globalThis as any;
	g.localStorage.clear?.();
	g.localStorage.token = 'tok';
	g.localStorage.removeItem('halo.fight.fold.chat');
	g.Image = class {
		set src(_: string) {}
	};
	api.getOrbitState.mockReset().mockResolvedValue({ n: {}, lo: {}, own: [], day: {}, pref: { mute: true }, doc: {}, at: 1 });
	api.saveOrbitState.mockReset().mockImplementation(async (_t: string, s: unknown) => s);
	const { user } = await import('$lib/stores');
	user.set({ id: 'u1', role: 'user' } as any);
});
afterEach(async () => {
	app?.$destroy();
	document.body.innerHTML = '';
	const { chatFolded } = await import('./fight-fold');
	chatFolded.set(false);
	vi.useRealTimers();
});
async function show(props: Record<string, unknown> = {}) {
	const { default: ReplyFight } = await import('./ReplyFight.svelte');
	app = new ReplyFight({ target: document.body, props: { id: 'm1', model: 'gemini-chat', since: Date.now() / 1000, ...props } as any });
	await vi.advanceTimersByTimeAsync(10);
}

describe('ReplyFight', () => {
	it('comes after a while, counts what was written, and goes when the answer is done', async () => {
		await show();
		await vi.advanceTimersByTimeAsync(3000);
		expect(q('[data-halo-battle]')).toBeFalsy();
		app.$set({ content: '写'.repeat(250) });
		await vi.advanceTimersByTimeAsync(1200);
		expect(q('[data-battle-style]').dataset.battleStyle).toBe('academy');
		expect(q('.pilot').getAttribute('src')).toContain('hero-gemini-0');
		expect(document.querySelectorAll('.bar .is-hit')).toHaveLength(2);
		expect(document.body.textContent).toContain('在写，已经写了 250 字');
		app.$set({ content: '写'.repeat(620) });
		await vi.advanceTimersByTimeAsync(800);
		expect(document.querySelectorAll('.bar .is-hit')).toHaveLength(5);
		app.$set({ done: true });
		await vi.advanceTimersByTimeAsync(100);
		expect(q('[data-halo-battle]').dataset.mood).toBe('won');
		expect(document.body.textContent).toContain('答完了');
		await vi.advanceTimersByTimeAsync(3000);
		expect(q('[data-halo-battle]')).toBeFalsy();
	});
	it('never comes for a quick answer, nor once it was folded up', async () => {
		await show();
		app.$set({ content: '好', done: true });
		await vi.advanceTimersByTimeAsync(6000);
		expect(q('[data-halo-battle]')).toBeFalsy();
		app.$destroy();
		await show({ id: 'm2', since: Date.now() / 1000 - 30 });
		expect(q('[data-halo-battle]')).toBeTruthy();
		q('[data-halo-battle-fold]').click();
		await vi.advanceTimersByTimeAsync(400);
		expect(q('[data-halo-battle]')).toBeFalsy();
		expect(localStorage.getItem('halo.fight.fold.chat')).toBe('1');
	});
});
