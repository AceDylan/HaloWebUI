/* eslint-disable @typescript-eslint/no-explicit-any -- the test DOM is untyped */
// An answer being written, mounted whole: the small fight stands under it while it is written, a
// finished one from before has none, and with 游戏点缀 off nothing of it is there.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
const api = vi.hoisted(() => ({ getOrbitState: vi.fn(), saveOrbitState: vi.fn() }));
vi.mock('$lib/apis/hermes', async (real) => ({ ...((await real()) as object), ...api }));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const q = (selector: string) => document.querySelector(selector) as any;
const fighting = () => Boolean(q('[data-halo-battle]'));
const until = async (check: () => boolean, label: string) => {
	const end = Date.now() + 45000;
	while (!check()) {
		if (Date.now() > end) throw new Error(`timed out waiting for ${label}`);
		await sleep(25);
	}
};
let app: any;

const show = async (message: Record<string, unknown>) => {
	const { default: ResponseMessage } = await import('./ResponseMessage.svelte');
	// loaded before the DOM is there, Svelte takes itself for a server and never animates
	const { readable } = await import('svelte/store');
	const noop = () => {};
	const reply = { id: 'r1', role: 'assistant', parentId: 'u1', childrenIds: [], model: 'gemini-chat', modelName: 'gemini-chat', content: '', ...message };
	const history: any = { currentId: 'r1', messages: { u1: { id: 'u1', role: 'user', content: '写一首诗', childrenIds: ['r1'] }, r1: reply } };
	app = new ResponseMessage({
		target: document.body,
		props: {
			chatId: 'chat-1', history, messageId: 'r1', siblings: ['r1'],
			showPreviousMessage: noop, showNextMessage: noop, updateChat: noop, editMessage: noop, saveMessage: noop, actionMessage: noop,
			deleteMessage: noop, submitMessage: noop, continueResponse: noop, regenerateResponse: noop, addMessages: noop
		},
		context: new Map<string, unknown>([['i18n', readable({ t: (key: string) => key, language: 'zh-CN' })]])
	} as any);
	return history;
};

beforeEach(async () => {
	const g = globalThis as any;
	g.localStorage.token = 'tok';
	g.Image = class {
		set src(_: string) {}
	};
	api.getOrbitState.mockResolvedValue({ n: {}, lo: {}, own: [], day: {}, pref: { mute: true }, doc: {}, at: 1 });
	api.saveOrbitState.mockImplementation(async (_t: string, s: unknown) => s);
	const { user, settings } = await import('$lib/stores');
	user.set({ id: 'u1', role: 'user' } as any);
	settings.set({} as any);
});
afterEach(() => {
	app?.$destroy();
	app = null;
	document.body.innerHTML = '';
});

describe('ResponseMessage: the fight of an answer', () => {
	it('stands under an answer being written, and goes once it is done', async () => {
		const now = Math.floor(Date.now() / 1000) - 10;
		const history = await show({ content: '床前明月光'.repeat(50), done: false, timestamp: now });
		await until(fighting, 'the fight');
		expect(q('.pilot').getAttribute('src')).toContain('hero-gemini-');
		history.messages.r1 = { ...history.messages.r1, done: true };
		app.$set({ history });
		await until(() => !fighting(), 'the fight to make room');
	});

	it('is the painter’s own while a picture is drawn, by the model that draws', async () => {
		const now = Math.floor(Date.now() / 1000) - 10;
		await show({ model: 'gpt-image', done: false, timestamp: now, statusHistory: [{ action: 'image_generation', done: false, total: 1 }] });
		await until(fighting, 'the fight');
		expect(q('[data-battle-style]').dataset.battleStyle).toBe('toon');
		expect(q('.party img').getAttribute('src')).toContain('hero-image-');
		expect(document.querySelectorAll('[data-halo-battle]')).toHaveLength(1);
	});

	it('is not there for an answer from before, nor with the play layer off', async () => {
		const now = Math.floor(Date.now() / 1000) - 10;
		await show({ content: '好的', done: true, timestamp: now });
		await sleep(900);
		expect(fighting()).toBe(false);
		app.$destroy();
		const { settings } = await import('$lib/stores');
		settings.set({ playLayer: false } as any);
		await show({ content: '好的', done: false, timestamp: now });
		await sleep(900);
		expect(fighting()).toBe(false);
	});
});
