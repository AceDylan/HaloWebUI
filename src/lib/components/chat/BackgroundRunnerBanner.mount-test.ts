// The banner over a chat whose reclaude / codex / agy runner is still working. Stopping the
// reply that launched it never reached the runner; the banner's own 停止 does, after a
// second press.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');

const api = vi.hoisted(() => ({ getOrbitState: vi.fn(async () => ({ n: {}, lo: {}, own: [], day: {}, pref: {}, doc: {}, at: 1 })), saveOrbitState: vi.fn(async (_t: string, s: unknown) => s), stopHermesBackgroundRunner: vi.fn(), getRunnerVoyages: vi.fn(async () => ({ live: true, running: [], voyages: [] })) }));
const toast = vi.hoisted(() => ({
	success: vi.fn(),
	error: vi.fn(),
	info: vi.fn(),
	warning: vi.fn()
}));
vi.mock('$lib/apis/hermes', () => api);
vi.mock('svelte-sonner', () => ({ toast }));
// The menu's rows without the headless library: always open, a click on the row's text.
vi.mock('bits-ui', async () => {
	const { default: PassThrough } = await import('$lib/test-support/PassThrough.svelte');
	const { default: MenuItem } = await import('$lib/test-support/ClickableSlot.svelte');
	return {
		DropdownMenu: { Root: PassThrough, Trigger: PassThrough, Content: PassThrough, Item: MenuItem }
	};
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const RUN = {
	run_id: '20260927-005655-f2dd355f',
	chat_id: 'chat-1',
	agent: 'reclaude',
	status: 'running',
	started_at: Date.now() / 1000 - 600,
	step: 12,
	last_activity: 'terminal: npm test',
	updated_at: Date.now() / 1000
};

let app: any;
let target: any;

const mount = async () => {
	const stores = await import('$lib/stores');
	stores.chatId.set('chat-1');
	stores.hermesBackgroundRuns.set([{ ...RUN }]);
	const { default: Banner } = await import('./BackgroundRunnerBanner.svelte');
	target = document.createElement('div');
	document.body.appendChild(target);
	app = new Banner({ target });
	await sleep(10);
	return stores;
};
const button = () => target.querySelector('[data-halo-background-runner-stop]') as any;

beforeEach(() => {
	(globalThis as any).localStorage.token = 'tok';
	api.stopHermesBackgroundRunner.mockReset();
	toast.success.mockReset();
	toast.error.mockReset();
});

afterEach(() => {
	app?.$destroy();
	target?.remove();
	app = null;
});

describe('BackgroundRunnerBanner', () => {
	it('shows a known runner as a flight, and only the plain strip when 游戏点缀 is off', async () => {
		const stores = await mount();
		stores.user.set({ id: 'u1', role: 'admin' } as never);
		for (let i = 0; i < 100 && !target.querySelector('[data-halo-flight]'); i++) await sleep(50);
		expect(target.querySelector('[data-halo-flight]')).toBeTruthy();
		expect(target.querySelectorAll('[data-halo-background-runner-port]').length).toBe(1);
		stores.settings.set({ playLayer: false });
		await sleep(30);
		expect(target.querySelector('[data-halo-flight]')).toBeFalsy();
		expect(target.querySelector('[data-halo-background-runner-port]').textContent).toContain('星港');
		expect(button()).toBeTruthy();
		stores.settings.set({});
		stores.user.set(undefined);
	});

	it('is a fight with all five buttons, folds to the strip, and ends with the report', async () => {
		const stores = await mount();
		stores.user.set({ id: 'u1', role: 'admin' } as never);
		const q = (sel: string) => target.querySelector(sel) as HTMLElement;
		for (let i = 0; i < 100 && !q('[data-halo-battle]'); i++) await sleep(50);
		stores.hermesBackgroundRuns.set([{ ...RUN, step: 18, last_activity: '在核对 **部署**', model: 'claude-example', beats: [{ n: 18, k: 'test' }] }]);
		await sleep(20);
		expect(q('[data-halo-battle]').textContent).toContain('第 18 步 · 再做 12 步打掉');
		expect(q('.say').textContent).toBe('在核对 部署');
		expect(q('.halo-runner')).toBeFalsy();
		expect(q('[data-runner-model]').textContent).toContain('claude-example');
		for (const name of ['ask', 'add', 'redirect', 'handoff', 'stop', 'port']) expect(target.querySelectorAll(`[data-halo-background-runner-${name}]`).length).toBe(1);
		// one choice on this device, and back
		q('[data-halo-battle-fold]').click();
		await sleep(20);
		expect(q('[data-halo-battle]')).toBeFalsy();
		expect(q('[data-halo-flight]')).toBeTruthy();
		expect(button()).toBeTruthy();
		expect(localStorage.getItem('halo.fight.fold')).toBe('1');
		q('[data-halo-battle-unfold]').click();
		await sleep(20);
		expect(q('[data-halo-battle]')).toBeTruthy();

		// gone from the list: nothing is said before its report is there
		stores.hermesBackgroundRuns.set([]);
		await sleep(20);
		expect(q('[data-halo-battle], [data-halo-battle-end]')).toBeFalsy();
		const notice = { id: 'a', role: 'user', content: `[后台任务完成通知] reclaude 运行 ${RUN.run_id} 已结束，状态：success，会话：x。` };
		const report = { id: 'b', role: 'assistant', parentId: 'a', content: '做完了', timestamp: Math.floor(Date.now() / 1000), done: true };
		app.$set({ history: { currentId: 'b', messages: { a: notice, b: report } } });
		for (let i = 0; i < 100 && !q('[data-halo-battle-end]'); i++) await sleep(50);
		expect(q('[data-halo-battle-end]').getAttribute('data-halo-battle-end')).toBe('won');
		expect(q('[data-halo-battle-end]').textContent).toContain('打赢 1 关 · 18 步');
		for (let i = 0; i < 100 && !q('[data-halo-battle-open]'); i++) await sleep(50);
		q('[data-halo-battle-open]').click();
		for (let i = 0; i < 100 && q('[data-halo-battle-open]'); i++) await sleep(50);
		expect(q('[data-halo-battle-end]').textContent).toContain('星币');
		// the next message is the end of it
		app.$set({ history: { currentId: 'c', messages: { a: notice, b: report, c: { id: 'c', role: 'user', parentId: 'b', content: '继续' } } } });
		await sleep(20);
		expect(q('[data-halo-battle-end]')).toBeFalsy();
		stores.user.set(undefined);
	});

	it('ends with the scene only while the chat keeps its room, and 看报告 goes to where the report starts', async () => {
		const chat = document.createElement('div');
		chat.id = 'messages-container';
		let room = 300;
		Object.defineProperty(chat, 'clientHeight', { get: () => room });
		const said = document.createElement('div');
		said.id = 'message-b';
		const seen = vi.fn();
		said.scrollIntoView = seen;
		chat.appendChild(said);
		document.body.appendChild(chat);
		let resized = () => {};
		vi.stubGlobal('ResizeObserver', class { constructor(run: () => void) { resized = run; } observe() {} disconnect() {} });
		window.ResizeObserver = globalThis.ResizeObserver;
		try {
			const stores = await mount();
			stores.user.set({ id: 'u1', role: 'admin' } as never);
			const q = (sel: string) => target.querySelector(sel) as HTMLElement;
			for (let i = 0; i < 100 && !q('[data-halo-battle]'); i++) await sleep(50);
			stores.hermesBackgroundRuns.set([]);
			const notice = { id: 'a', role: 'user', content: `[后台任务完成通知] reclaude 运行 ${RUN.run_id} 已结束，状态：success，会话：x。` };
			const report = { id: 'b', role: 'assistant', parentId: 'a', content: '做完了', timestamp: Math.floor(Date.now() / 1000), done: true };
			app.$set({ history: { currentId: 'b', messages: { a: notice, b: report } } });
			for (let i = 0; i < 100 && !q('[data-mood="won"]'); i++) await sleep(20);
			expect(q('[data-mood="won"]')).toBeTruthy();
			resized();
			await sleep(20);
			expect(q('[data-mood="won"]')).toBeTruthy();
			// the report's suggestions open below: the strip at once
			room = 40;
			resized();
			await sleep(20);
			expect(q('[data-mood="won"]')).toBeFalsy();
			q('[data-halo-battle-report]').click();
			await sleep(400);
			expect(seen.mock.calls).toEqual([[{ block: 'start' }], [{ block: 'start' }]]);
			stores.user.set(undefined);
		} finally {
			chat.remove();
			Reflect.deleteProperty(window, 'ResizeObserver');
			vi.unstubAllGlobals();
		}
	});

	it('updates the model and effort per runner, including configuration-only and legacy reports', async () => {
		const stores = await mount();
		const label = () => target.querySelector('[data-runner-model]').textContent.trim();
		expect(label()).toBe('模型未上报 · 思考强度 未上报');
		stores.hermesBackgroundRuns.set([{ ...RUN, model: 'gpt-example', reasoning_effort: 'xhigh' }]);
		await sleep(10);
		expect(label()).toBe('gpt-example · 思考强度 超高');
		stores.hermesBackgroundRuns.set([{ ...RUN, run_id: 'next', model: 'Gemini', reasoning_effort: 'high', model_source: 'config' }]);
		await sleep(10);
		expect(label()).toBe('Gemini · 思考强度 高（配置）');
		expect(target.textContent).not.toContain('gpt-example');
	});
	it('labels the official runner and stops its run with the same id', async () => {
		const stores = await mount();
		stores.hermesBackgroundRuns.set([{ ...RUN, agent: 'officlaude' }]);
		await sleep(10);
		expect(
			target
				.querySelector('[data-halo-background-runner]')
				.getAttribute('data-halo-background-runner')
		).toBe('officlaude');
		expect(target.textContent).toContain('官方 Claude');
		expect(button().getAttribute('aria-label')).toBe('停止 官方 Claude');
		api.stopHermesBackgroundRunner.mockResolvedValue({ stopped: true, report_shown: true });
		button().click();
		await sleep(10);
		button().click();
		await sleep(20);
		expect(api.stopHermesBackgroundRunner).toHaveBeenCalledWith('tok', RUN.run_id);
		expect(toast.success.mock.calls[0][0]).toContain('已停止 官方 Claude');
	});

	it('puts the command that adds a requirement in the composer', async () => {
		await mount();
		const sent: any[] = [];
		const listen = (event: any) => sent.push(event.detail);
		window.addEventListener('chat:set-input', listen);
		(target.querySelector('[data-halo-background-runner-add]') as any).click();
		window.removeEventListener('chat:set-input', listen);
		expect(sent).toEqual([{ prompt: '/reclaude 补充 ', before: true }]);
		expect(api.stopHermesBackgroundRunner).not.toHaveBeenCalled();
	});

	it('puts the command that changes course at once in the composer', async () => {
		await mount();
		const sent: unknown[] = [];
		const listen = (event: Event) => sent.push((event as CustomEvent).detail);
		window.addEventListener('chat:set-input', listen);
		(target.querySelector('[data-halo-background-runner-redirect]') as HTMLElement).click();
		window.removeEventListener('chat:set-input', listen);
		expect(sent).toEqual([{ prompt: '/reclaude 改 ', before: true }]);
		// Composing the command stops nothing; hermes stops the round when it is sent.
		expect(api.stopHermesBackgroundRunner).not.toHaveBeenCalled();
	});

	it('offers the other runners to take over, and only fills the input with the one picked', async () => {
		const stores = await mount();
		const offered = () =>
			Array.from(
				target.querySelectorAll('[data-halo-background-runner-handoff-to]') as HTMLElement[]
			);
		const names = () => offered().map((el) => el.textContent?.trim());
		expect(names()).toEqual(['官方 Claude', 'offiagy', 'codex']);
		stores.hermesBackgroundRuns.set([{ ...RUN, agent: 'codex' }]);
		await sleep(10);
		expect(names()).toEqual(['官方 Claude', 'offiagy']);
		const trigger = target.querySelector('[data-halo-background-runner-handoff]') as HTMLElement;
		expect(trigger.getAttribute('aria-label')).toBe('换人接手 codex 的任务');

		const sent: unknown[] = [];
		const listen = (event: Event) => sent.push((event as CustomEvent).detail);
		window.addEventListener('chat:set-input', listen);
		(offered()[1].parentElement as HTMLElement).click();
		window.removeEventListener('chat:set-input', listen);
		expect(sent).toEqual([{ prompt: `/offiagy 接手 ${RUN.run_id} `, before: true }]);
		// The run goes on until the message is sent.
		expect(api.stopHermesBackgroundRunner).not.toHaveBeenCalled();
	});

	it('opens the side chat of the run beside the chat, and closes it again', async () => {
		const stores = await mount();
		const { get } = await import('svelte/store');
		const ask = target.querySelector('[data-halo-background-runner-ask]') as HTMLElement;
		ask.click();
		await sleep(10);
		expect(get(stores.runnerSideChat)).toEqual({
			run_id: RUN.run_id,
			agent: 'reclaude',
			chat_id: 'chat-1'
		});
		expect(ask.getAttribute('aria-expanded')).toBe('true');
		ask.click();
		expect(get(stores.runnerSideChat)).toBeNull();
	});

	it('stops the runner on the second press and drops the banner', async () => {
		const stores = await mount();
		api.stopHermesBackgroundRunner.mockResolvedValue({ stopped: true, report_shown: true });

		button().click();
		await sleep(10);
		expect(api.stopHermesBackgroundRunner).not.toHaveBeenCalled();
		expect(button().textContent.trim()).toBe('确认停止');

		button().click();
		await sleep(20);
		expect(api.stopHermesBackgroundRunner).toHaveBeenCalledWith('tok', RUN.run_id);
		const { get } = await import('svelte/store');
		expect(get(stores.hermesBackgroundRuns)).toEqual([]);
		expect(toast.success).toHaveBeenCalledTimes(1);
		expect(toast.success.mock.calls[0][0]).toContain('直接回复就能让它按新说明接着做');
		expect(target.querySelector('[data-halo-background-runner]')).toBeFalsy();
	});

	it('does not promise a follow-up for a run stopped before it had a session', async () => {
		await mount();
		api.stopHermesBackgroundRunner.mockResolvedValue({
			stopped: true,
			report_shown: true,
			resumable: false
		});
		button().click();
		await sleep(10);
		button().click();
		await sleep(20);
		expect(toast.success.mock.calls[0][0]).toBe('已停止 reclaude');
	});

	it('keeps the banner and says why when the stop fails', async () => {
		const stores = await mount();
		api.stopHermesBackgroundRunner.mockRejectedValue('这个 Hermes 还不能停止后台任务');

		button().click();
		await sleep(10);
		button().click();
		await sleep(20);
		const { get } = await import('svelte/store');
		expect(get(stores.hermesBackgroundRuns).length).toBe(1);
		expect(toast.error.mock.calls[0][0]).toContain('这个 Hermes 还不能停止后台任务');
		expect(button().textContent.trim()).toBe('停止');
	});

	it('says how long its tasks usually take, and that this one is longer', async () => {
		const stores = await mount();
		const line = () => target.querySelector('[data-halo-background-runner-time]').textContent;
		expect(line()).not.toContain('平时');
		stores.hermesBackgroundRuns.set([{ ...RUN, usual: { low: 480, high: 1200, long: 1500 } }]);
		await sleep(10);
		expect(line()).toContain('已运行 10 分钟（平时 8 到 20 分钟） · 第 12 步');
		stores.hermesBackgroundRuns.set([{ ...RUN, usual: { low: 60, high: 180, long: 240 } }]);
		await sleep(10);
		expect(line()).toContain('已运行 10 分钟（比平时久，平时 1 到 3 分钟）');
	});

	it('says when a runner has gone quiet', async () => {
		const stores = await mount();
		expect(target.querySelectorAll('[data-halo-background-runner-quiet]').length).toBe(0);
		stores.hermesBackgroundRuns.set([{ ...RUN, updated_at: Date.now() / 1000 - 12.5 * 60 }]);
		await sleep(10);
		expect(target.querySelector('[data-halo-background-runner-quiet]').textContent).toContain(
			'12 分钟没有新进度'
		);
	});
});
