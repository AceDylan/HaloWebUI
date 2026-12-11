import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { tick } from 'svelte';
import { installDominoDom } from '$lib/test-support/domino-dom';
installDominoDom('http://localhost/auto');
const api = vi.hoisted(() => ({
	createAutoRoute: vi.fn(),
	getAutoRoute: vi.fn(),
	listAutoRoutes: vi.fn(),
	cancelAutoRoute: vi.fn()
}));
vi.mock('$lib/apis/auto', async (original) => ({ ...(await original<any>()), ...api }));
const nav = vi.hoisted(() => ({ goto: vi.fn(), replaceState: vi.fn() }));
vi.mock('$app/navigation', () => nav);
const files = vi.hoisted(() => ({
	uploadFileReliably: vi.fn(),
	uploadErrorText: (e: any) => e.message
}));
vi.mock('$lib/utils/reliable-upload', () => files);
const audioApi = vi.hoisted(() => ({
	transcribeAudio: vi.fn()
}));
vi.mock('$lib/apis/audio', async (original) => ({
	...(await original<typeof import('$lib/apis/audio')>()),
	...audioApi
}));
const toastMock = vi.hoisted(() => ({
	info: vi.fn(),
	error: vi.fn(),
	success: vi.fn(),
	warning: vi.fn()
}));
vi.mock('svelte-sonner', () => ({ toast: toastMock }));
let Home: any, stores: any, app: any, target: HTMLElement;
const wait = () => new Promise((resolve) => setTimeout(resolve, 20));
const until = async (fn: () => boolean) => {
	for (let i = 0; i < 100 && !fn(); i++) await wait();
	expect(fn()).toBe(true);
};
const row = (extra = {}) => ({
	id: 'r1',
	question: '比较方案',
	status: 'routing',
	mode: null,
	target_id: null,
	target_status: null,
	href: null,
	reason: '',
	error: '',
	created_at: 1,
	auto_start: false,
	...extra
});
beforeAll(async () => {
	stores = await import('$lib/stores');
	Home = (await import('./AutoHome.svelte')).default;
});
beforeEach(() => {
	Object.values(api).forEach((fn) => fn.mockReset());
	audioApi.transcribeAudio.mockReset();
	toastMock.info.mockReset();
	toastMock.error.mockReset();
	nav.goto.mockReset();
	nav.replaceState.mockReset();
	sessionStorage.clear();
	localStorage.token = 'test';
	stores.config.set({ features: { enable_agent_teams: true, enable_web_search: true } });
	stores.mobile.set(false);
	api.listAutoRoutes.mockResolvedValue({ items: [], more: false });
	api.createAutoRoute.mockResolvedValue(row());
	api.getAutoRoute.mockResolvedValue(row());
	target = document.createElement('div');
	document.body.appendChild(target);
});
afterEach(() => {
	app?.$destroy();
	target.remove();
	app = null;
});
async function mount() {
	app = new Home({ target });
	await tick();
	await wait();
}
async function typeQuestion(text: string) {
	const input = target.querySelector('[aria-label="问题或任务"]') as HTMLTextAreaElement;
	input.value = text;
	input.dispatchEvent(new Event('input', { bubbles: true }));
	await tick();
}
async function submit() {
	target
		.querySelector('form')!
		.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
	await tick();
	await wait();
}

describe('automatic workbench', () => {
	it('carries incoming drafts, attachments and constraints into one request', async () => {
		const { handOff } = await import('$lib/utils/handoff');
		handOff(sessionStorage, {
			to: 'auto',
			text: '比较方案',
			context: '只分析',
			files: [{ id: 'f1', name: 'notes.txt', type: 'file' }]
		});
		await mount();
		await submit();
		expect(api.createAutoRoute).toHaveBeenCalledTimes(1);
		expect(api.createAutoRoute.mock.calls[0][1]).toMatchObject({
			question: '比较方案',
			context: '只分析',
			files: ['f1'],
			mode: 'auto',
			auto_start: false
		});
		expect(target.textContent).toContain('正在选择处理方式');
	});
	it.each([
		['answer', '/answer/a1'],
		['discuss', '/discuss/d1'],
		['team', '/teams/t1']
	])('opens the selected %s workbench', async (mode, href) => {
		api.getAutoRoute.mockResolvedValue(
			row({ status: 'dispatched', mode, target_id: 'target', href, reason: '按目标选择' })
		);
		await mount();
		await typeQuestion('请处理问题');
		await submit();
		await until(() => nav.goto.mock.calls.length > 0);
		expect(nav.goto).toHaveBeenCalledWith(href);
	});
	it('reuses the key when a response is lost and across a reload', async () => {
		api.createAutoRoute.mockRejectedValue(new Error('network'));
		await mount();
		await typeQuestion('解释报错');
		await submit();
		const key = api.createAutoRoute.mock.calls[0][1].client_key;
		app.$destroy();
		app = null;
		target.innerHTML = '';
		await mount();
		await submit();
		expect(api.createAutoRoute.mock.calls[1][1].client_key).toBe(key);
	});
	it('can cancel before dispatch and never navigates after cancellation', async () => {
		api.cancelAutoRoute.mockResolvedValue(row({ status: 'cancelled' }));
		await mount();
		await typeQuestion('解释报错');
		await submit();
		const cancel = Array.from(target.querySelectorAll('button')).find(
			(b) => b.textContent === '取消分流'
		)!;
		cancel.click();
		await wait();
		expect(api.cancelAutoRoute).toHaveBeenCalledWith('test', 'r1');
		expect(target.textContent).toContain('已取消');
		expect(nav.goto).not.toHaveBeenCalled();
	});
});

it('uses fixed cursor pages and applies server-side search without retaining old rows', async () => {
	api.listAutoRoutes.mockResolvedValueOnce({
		items: [row({ id: 'first', title: '第一页标题' })],
		more: true,
		next: '1:first'
	});
	await mount();
	expect(target.textContent).toContain('第一页标题');
	api.listAutoRoutes.mockResolvedValueOnce({
		items: [row({ id: 'second', title: '第二页标题' })],
		more: false,
		next: null
	});
	Array.from(target.querySelectorAll('button'))
		.find((b) => b.textContent === '下一页')!
		.click();
	await until(() => !!target.textContent?.includes('第二页标题'));
	expect(target.textContent).not.toContain('第一页标题');
	expect(api.listAutoRoutes.mock.calls.at(-1)?.[1].before).toBe('1:first');
	const input = target.querySelector('[aria-label="搜索处理记录"]') as HTMLInputElement;
	input.value = '数据库';
	input.dispatchEvent(new Event('input', { bubbles: true }));
	await tick();
	api.listAutoRoutes.mockResolvedValueOnce({ items: [], more: false, next: null });
	input.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
	await until(() => api.listAutoRoutes.mock.calls.at(-1)?.[1].q === '数据库');
	expect(api.listAutoRoutes.mock.calls.at(-1)?.[1].before).toBeNull();
});

it('says when each way fits, Hermes first, and opens Hermes in its chat', async () => {
	await mount();
	const guide = [...target.querySelectorAll('[data-auto-guide-mode]')].map((li: any) =>
		li.getAttribute('data-auto-guide-mode')
	);
	expect(guide).toEqual(['hermes', 'answer', 'discuss', 'team']);
	expect(target.querySelector('[data-auto-guide]')?.textContent).toContain('本机小事');
	const options = [...target.querySelectorAll('[aria-label="处理方式"] option')].map((o: any) => o.value);
	expect(options).toEqual(['auto', 'hermes', 'answer', 'discuss', 'team']);
	stores.config.set({ features: { enable_agent_teams: false, enable_web_search: true } });
	await tick();
	expect(target.querySelector('[data-auto-guide-mode="team"]')).toBeFalsy();
	api.getAutoRoute.mockResolvedValue(
		row({ status: 'dispatched', mode: 'hermes', target_id: 'hc1', href: '/c/hc1' })
	);
	await typeQuestion('看下容器日志');
	await submit();
	await until(() => nav.goto.mock.calls.length === 1);
	expect(nav.goto.mock.calls[0][0]).toBe('/c/hc1');
});

describe('installed app system share draft', () => {
	// Mount the very route declared by the installed app manifest.
	const owner = { id: 'owner1', role: 'user' };
	const mountShare = async (search: string) => {
		const targetUrl = new URL('/auto/share' + search, 'http://localhost');
		Object.defineProperty(window, 'location', { configurable: true, value: targetUrl });
		const Page = (await import('../../../routes/(app)/auto/share/+page.svelte')).default;
		app = new Page({ target });
		await tick();
		await wait();
	};
	const unmount = () => { app.$destroy(); app = null; target.innerHTML = ''; };
	const input = () => target.querySelector('[aria-label="问题或任务"]') as HTMLTextAreaElement;
	it('captures title, text and URL as plain editable content, isolated from ordinary drafts', async () => {
		stores.user.set(owner);
		sessionStorage.setItem('halo.auto.draft', JSON.stringify({ question: 'ordinary draft', attachments: [{id:'private-file'}] }));
		await mountShare('?' + new URLSearchParams({title:'标题', text:'<b>原文</b>', url:'https://example.test/post', q:'not a Hub question'}));
		expect(input().value).toBe('标题\n\n<b>原文</b>\n\nhttps://example.test/post');
		expect(api.createAutoRoute).not.toHaveBeenCalled();
		expect(nav.goto).not.toHaveBeenCalled();
		const path = nav.replaceState.mock.calls[0][0];
		expect(path).toMatch(/^\/auto\/share\?draft=[a-f0-9-]+$/);
		await typeQuestion('请总结这一段，先不联网');
		unmount();
		await mountShare(new URL(path, 'http://localhost').search);
		expect(input().value).toBe('请总结这一段，先不联网');
		expect(api.createAutoRoute).not.toHaveBeenCalled();
		await submit();
		expect(api.createAutoRoute).toHaveBeenCalledTimes(1);
		expect(api.createAutoRoute.mock.calls[0][1]).toMatchObject({question:'请总结这一段，先不联网', files:[]});
		expect(JSON.parse(sessionStorage.getItem('halo.auto.draft')!).question).toBe('ordinary draft');
		unmount();
		stores.user.set({id:'another'});
		await mountShare(new URL(path, 'http://localhost').search);
		expect(input().value).toBe('');
	});
	it('preserves a long share for editing but blocks accidental truncated dispatch', async () => {
		stores.user.set(owner);
		await mountShare('?text=' + 'a'.repeat(8001));
		expect(input().value.length).toBe(8001);
		expect(target.textContent).toContain('精简至 8000');
		await submit();
		expect(api.createAutoRoute).not.toHaveBeenCalled();
	});
});

describe('auto voice input', () => {
	class MockRecorder {
		state = 'inactive';
		mimeType = 'audio/webm';
		onstart: (() => void) | null = null;
		onstop: (() => void) | null = null;
		ondataavailable: ((e: { data: Blob }) => void) | null = null;
		start() {
			this.state = 'recording';
			this.onstart?.();
		}
		stop() {
			this.state = 'inactive';
			queueMicrotask(() => {
				this.ondataavailable?.({ data: new Blob(['audio'], { type: 'audio/webm' }) });
				this.onstop?.();
			});
		}
	}

	it('appends voice transcript to draft, enforces 8000 char cap, and disables while busy', async () => {
		const track = { stop: vi.fn() };
		vi.stubGlobal('navigator', {
			platform: 'Linux',
			userAgent: 'test',
			mediaDevices: { getUserMedia: vi.fn(async () => ({ getTracks: () => [track] })) }
		});
		vi.stubGlobal('MediaRecorder', MockRecorder);
		try {
			stores.config.set({
				features: { enable_agent_teams: true, enable_web_search: true },
				audio: { use_hermes_config: true, stt: { engine: 'hermes' } }
			});
			audioApi.transcribeAudio.mockResolvedValueOnce({ text: '补充语音内容', no_speech: false });

			await mount();
			await typeQuestion('已有草稿');

			const micBtn = target.querySelector('[data-auto-voice-input]') as HTMLButtonElement;
			expect(micBtn).toBeTruthy();
			expect(micBtn.disabled).toBe(false);
			micBtn.click();
			await tick();
			await wait();

			const confirmBtn = target.querySelector(
				'button[aria-label="完成录音"]'
			) as HTMLButtonElement;
			expect(confirmBtn).toBeTruthy();
			confirmBtn.click();
			await until(() => audioApi.transcribeAudio.mock.calls.length === 1);
			await wait();

			const textarea = target.querySelector('[aria-label="问题或任务"]') as HTMLTextAreaElement;
			expect(textarea.value).toBe('已有草稿补充语音内容');

			// Near 8000-char limit -> truncates cleanly and notifies user.
			await typeQuestion('a'.repeat(7995));
			audioApi.transcribeAudio.mockResolvedValueOnce({ text: '1234567890', no_speech: false });
			(target.querySelector('[data-auto-voice-input]') as HTMLButtonElement).click();
			await tick();
			await wait();
			(target.querySelector('button[aria-label="完成录音"]') as HTMLButtonElement).click();
			await until(() => audioApi.transcribeAudio.mock.calls.length === 2);
			await wait();

			expect(textarea.value.length).toBe(8000);
			expect(toastMock.info).toHaveBeenCalledWith('已达到 8000 字上限，仅保留能放下的部分');

			// When routing is busy, microphone button is disabled.
			await submit();
			const busyMic = target.querySelector('[data-auto-voice-input]') as HTMLButtonElement;
			expect(busyMic.disabled).toBe(true);
		} finally {
			vi.unstubAllGlobals();
		}
	});
});
