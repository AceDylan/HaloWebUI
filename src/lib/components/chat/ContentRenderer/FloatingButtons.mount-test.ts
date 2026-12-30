// Mounts the buttons over a selection: 「核实」 is offered where web search is, asks the server with
// the words around the selection, and its verdict becomes the thread's answer.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { writable } from 'svelte/store';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');

const checkFact = vi.hoisted(() => vi.fn());
vi.mock('$lib/apis/fact-check', async (original) => ({
	...(await original<typeof import('$lib/apis/fact-check')>()),
	checkFact
}));
vi.mock('$lib/apis/openai', () => ({ chatCompletion: vi.fn() }));
vi.mock('$lib/components/chat/Messages/Markdown.svelte', async () => ({
	default: (await import('$lib/test-support/ContentStub.svelte')).default
}));
vi.mock('svelte-sonner', () => ({ toast: { info: vi.fn(), error: vi.fn(), message: vi.fn() } }));

const until = async (check: () => unknown) => {
	const end = Date.now() + 10000;
	while (!check()) {
		if (Date.now() > end) throw new Error(`timed out: ${document.body.textContent}`);
		await new Promise((done) => setTimeout(done, 10));
	}
};
type Thread = import('$lib/utils/selection-threads').SelectionThread;
type Mounted = { $destroy: () => void; $set: (props: Record<string, unknown>) => void };
let app: Mounted | null = null;
let threads: Thread[] = [];
const quote = '珠峰高 8848.86 米';
const mount = async (props: Record<string, unknown> = {}) => {
	const { default: FloatingButtons } = await import('./FloatingButtons.svelte');
	const target = document.createElement('div');
	document.body.appendChild(target);
	threads = [];
	app = new FloatingButtons({
		target,
		context: new Map([['i18n', writable({ t: (key: string) => key })]]),
		props: {
			id: 'm1',
			model: 'gpt-chat',
			messages: [
				{ role: 'user', content: '珠峰多高' },
				{ role: 'assistant', content: `<details type="reasoning">${quote}？想想</details>${quote}。` }
			],
			pendingSelection: { quote, sourceMessageHash: 'h', anchor: { start: 0, end: 5, exact: quote, prefix: '', suffix: '' } },
			pendingSelectionPosition: { top: 0, left: 0 },
			onThreadsChange: (update: (list: Thread[]) => Thread[]) => {
				threads = update(threads);
				app?.$set({ threads, threadLayouts: { [threads[0]?.id]: { markerTop: 0, markerLeft: 0, cardTop: 0, cardLeft: 0, cardMaxWidth: 300 } } });
			},
			onSetActiveThread: (id: string | null) => app?.$set({ activeThreadId: id }),
			...props
		} as never
	}) as unknown as Mounted;
	return target;
};
const verify = () =>
	Array.from(document.body.querySelectorAll('button')).find((el) => el.textContent?.trim() === '核实') as HTMLButtonElement;

beforeEach(async () => {
	(globalThis as unknown as { localStorage: Record<string, string> }).localStorage.token = 'tok';
	checkFact.mockReset();
	const { config, user } = await import('$lib/stores');
	config.set({ features: { enable_halo_web_search: true } } as never);
	user.set({ id: 'u1', role: 'user', permissions: { features: { web_search: true } } } as never);
});
afterEach(() => {
	app?.$destroy();
	app = null;
	document.body.innerHTML = '';
});

it('checks the selected sentence and shows the verdict in its thread', async () => {
	let finish: (value: unknown) => void = () => {};
	checkFact.mockReturnValue(new Promise((done) => (finish = done)));
	await mount();
	verify().click();
	await until(() => document.body.textContent?.includes('正在联网查证'));
	const [token, body] = checkFact.mock.calls[0];
	expect(token).toBe('tok');
	expect(body).toEqual({ quote, context: `${quote}。`, question: '珠峰多高' });
	finish({ verdict: 'true', content: '**✅ 属实**　与官方公布一致' });
	await until(() => threads[0]?.turns[1]?.role === 'assistant' && threads[0].turns[1].state === 'done');
	expect(threads[0].turns[1]).toMatchObject({ content: '**✅ 属实**　与官方公布一致' });
	await until(() => !document.body.textContent?.includes('正在联网查证'));
});

it('keeps the reason when it could not be checked', async () => {
	checkFact.mockRejectedValue({ detail: '联网查证超时了，请稍后再试' });
	await mount();
	verify().click();
	await until(() => threads[0]?.turns[1]?.role === 'assistant' && threads[0].turns[1].state === 'error');
	expect(threads[0].turns[1]).toMatchObject({ content: '联网查证超时了，请稍后再试' });
});

it('is not offered without web search or its permission', async () => {
	const { config, user } = await import('$lib/stores');
	user.set({ id: 'u1', role: 'user', permissions: { features: { web_search: false } } } as never);
	await mount();
	expect(verify()).toBeUndefined();
	user.set({ id: 'u1', role: 'admin' } as never);
	await until(verify);
	config.set({ features: { enable_halo_web_search: false } } as never);
	await until(() => !verify());
});

it('opens as a sheet on the page itself on a phone, where the composer does not cover it', async () => {
	const { mobile } = await import('$lib/stores');
	mobile.set(true);
	checkFact.mockResolvedValue({ verdict: 'true', content: '属实' });
	const target = await mount();
	verify().click();
	await until(() => document.body.querySelector('.selection-thread-sheet'));
	const sheet = document.body.querySelector('.selection-thread-sheet');
	expect(sheet?.parentNode === document.body).toBe(true);
	mobile.set(false);
	await until(() => !document.body.querySelector('.selection-thread-sheet'));
	expect(target.querySelector('.selection-thread-card')).toBeTruthy();
	app?.$destroy();
	app = null;
	expect(document.body.querySelector('.selection-thread-card')).toBeFalsy();
});
