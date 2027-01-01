// 视频工作台: the brief starts a new Hermes chat on the server (a runner by its command in front)
// and the workbench follows the task; the library comes a page at a time, links back to the chat
// and takes a video out.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/workspace/videos');

const nav = vi.hoisted(() => ({ goto: vi.fn(), replaceState: vi.fn(), afterNavigate: vi.fn() }));
vi.mock('$app/navigation', () => nav);
vi.mock('$lib/apis/vault', () => ({ searchVaultNotes: vi.fn(), getVaultNote: vi.fn() }));
vi.mock('$app/stores', async () => {
	const { writable } = await import('svelte/store');
	return { page: writable({ url: new URL('http://localhost/workspace/videos') }), navigating: writable(null), updated: { subscribe: writable(false).subscribe } };
});
const api = vi.hoisted(() => ({
	getVideoPage: vi.fn(),
	getVideoCovers: vi.fn(),
	deleteLibraryVideo: vi.fn(async () => ({ deleted: true, freed: 2048 })),
	deleteMusicFile: vi.fn(async () => ({ deleted: 1, freed: 1000 })),
	deleteVideoTask: vi.fn(async () => ({ deleted: true, videos: 1, freed: 4096 })),
	getMusicPage: vi.fn(),
	getMusicFiles: vi.fn(async () => [] as any[]),
	startVideoTask: vi.fn(),
	getVideoReceipt: vi.fn(),
	getVideoTasks: vi.fn(async () => [] as any[]),
	getVideoTaskPage: vi.fn(),
	getVideoTask: vi.fn(),
	stopVideoTask: vi.fn(),
	replyVideoTask: vi.fn(),
	redrawVideoCover: vi.fn(),
	getPcStatus: vi.fn(async () => ({ state: 'ready', checkedAt: Date.now() - 12_000 })),
	videoPoster: (v: any) => v.cover || (v.fileId ? `/api/v1/video-studio/thumb/${v.fileId}` : ''),
	videoTaskLive: (task: any) => task?.state === 'running' || task?.state === 'background',
	videoTaskCovering: (task: any) =>
		(task?.videos ?? []).some((v: any) => v.coverStatus === 'generating')
}));
vi.mock('$lib/apis/video-studio', () => api);
const upload = vi.hoisted(() => ({ uploadFileReliably: vi.fn() }));
vi.mock('$lib/utils/reliable-upload', () => upload);
const prepApi = vi.hoisted(() => ({
	startStudioPrep: vi.fn(),
	getStudioPrep: vi.fn(),
	cancelStudioPrep: vi.fn(async () => ({})),
	getStudioFlow: vi.fn(),
	setStudioFlow: vi.fn()
}));
vi.mock('$lib/apis/studio-prep', () => prepApi);
// bits-ui's Select needs pointer events the test DOM lacks (剧本流程 dialog): a native <select>.
vi.mock('$lib/components/common/HaloSelect.svelte', async () => ({
	default: (await import('./test-stubs/SelectStub.svelte')).default
}));
const toasts = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }));
vi.mock('$lib/services/models', () => ({ ensureModels: vi.fn(async () => {}) }));
vi.mock('svelte-sonner', () => ({ toast: toasts }));

// The browser reads the music's length from its metadata; this one says 163.6 s (2:43), or
// fails to decode a file whose URL says so.
let audioProbes = 0;
class FakeAudio {
	duration = NaN;
	preload = '';
	onloadedmetadata: (() => void) | null = null;
	onerror: (() => void) | null = null;
	constructor() {
		audioProbes += 1;
	}
	set src(value: string) {
		setTimeout(() => {
			if (value.includes('broken')) this.onerror?.();
			else {
				this.duration = 163.6;
				this.onloadedmetadata?.();
			}
		}, 1);
	}
	removeAttribute() {}
	load() {}
}

const dropOn = async (el: any, file: File) => {
	const event: any = new Event('drop');
	event.dataTransfer = { files: [file], types: ['Files'] };
	el.dispatchEvent(event);
	await sleep(40);
};
const mp3 = (name = '夏日.mp3', bytes = [0x49, 0x44, 0x33, 4, 0, 0]) => new File([new Uint8Array(bytes)], name, { type: 'audio/mpeg' });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
// the ConfirmDialog's confirm button (its last button)
const confirmDelete = async () => {
	const buttons = Array.from(document.querySelectorAll('button') as any).filter((b: any) => b.textContent.trim() === '删除');
	(buttons.at(-1) as any).click();
	await sleep(30);
};
// what 开始制作 sent to the server: the brief as `text`, with the files, the maker and the words
const sent = () => {
	const form = api.startVideoTask.mock.calls.at(-1)[1];
	return { ...form, text: form.brief };
};
const videoTask = (extra: Record<string, unknown> = {}) => ({
	id: 'chat-v1',
	chatId: 'chat-v1',
	messageId: 'm2',
	stopRef: extra.runner ? 'runner:' + (extra.runner as { runId: string }).runId : 'hermes-task-1',
	title: '番茄工作法',
	maker: 'Hermes',
	state: 'running',
	now: '在执行 terminal：python3 film.py board.json',
	prep: null,
	steps: 3,
	startedAt: Math.floor(Date.now() / 1000) - 75,
	endedAt: null,
	videos: [],
	runner: null,
	error: '',
	endedIn: null,
	...extra
});
let stores: any;
const apps: any[] = [];

const video = (n: number, extra: Record<string, unknown> = {}) => ({
	id: `video_${n}`,
	fileId: `f${n}`,
	url: `/api/v1/files/f${n}/content`,
	name: `clip-${n}.mp4`,
	title: `clip-${n}`,
	size: 2048,
	contentType: 'video/mp4',
	origin: 'hermes',
	createdAt: 1_700_000_000_000 + n,
	...extra
});

beforeAll(async () => {
	stores = await import('$lib/stores');
}, 60000);

beforeEach(() => {
	nav.goto.mockReset();
	api.startVideoTask.mockReset();
	api.getVideoReceipt.mockReset();
	api.getVideoReceipt.mockResolvedValue({status:'missing'});
	api.startVideoTask.mockImplementation(async () => videoTask());
	api.getVideoTasks.mockReset();
	api.getVideoTaskPage.mockReset().mockImplementation(async () => ({items: await api.getVideoTasks(), next: null}));
	api.getVideoTasks.mockResolvedValue([]);
	api.getVideoTask.mockReset();
	api.stopVideoTask.mockReset();
	api.redrawVideoCover.mockClear();
	api.getVideoPage.mockReset();
	api.getVideoCovers.mockReset().mockResolvedValue([]);
	api.deleteLibraryVideo.mockClear();
	api.deleteMusicFile.mockClear();
	api.deleteVideoTask.mockClear();
	api.getMusicPage.mockReset();
	api.getMusicFiles.mockReset();
	api.getMusicFiles.mockResolvedValue([]);
	upload.uploadFileReliably.mockReset();
	Object.values(toasts).forEach((fn) => fn.mockClear());
	audioProbes = 0;
	(globalThis as any).Audio = FakeAudio;
	(globalThis as any).URL.createObjectURL ??= () => 'blob:local';
	(globalThis as any).URL.revokeObjectURL ??= () => {};
	sessionStorage.clear();
	localStorage.clear();
	localStorage.removeItem('halo.videoStudio.settings');
	sessionStorage.removeItem('halo.videoStudio.prepJob');
	prepApi.startStudioPrep.mockReset();
	// 提示词增强 is always on: by default the job starts on the server (an id the brief does not carry)
	prepApi.startStudioPrep.mockImplementation(async () => prepJob({ id: 'job-bg', status: 'running', result: null }));
	prepApi.getStudioPrep.mockReset();
	prepApi.cancelStudioPrep.mockClear();
	prepApi.getStudioFlow.mockReset();
	prepApi.getStudioFlow.mockResolvedValue({ flow: { writer: '', reviewer: '', approval: 'auto' } });
	localStorage.token = 'token';
	stores.config.set({ features: {}, hermes_agent_model_ids: ['hermes-agent'] } as any);
	stores.user.set({ id: 'u1', role: 'admin' } as any);
	stores.models.set([
		{ id: 'openai.gpt-chat', name: 'gpt-chat' },
		{ id: 'hermes.hermes-agent', name: 'Hermes', original_id: 'hermes-agent' }
	] as any);
});

afterEach(() => {
	apps.splice(0).forEach((app) => app.$destroy());
	document.body.innerHTML = '';
});

const mount = async (linkedItem = '') => {
	const { writable } = await import('svelte/store');
	const { default: Videos } = await import('./Videos.svelte');
	const target = document.createElement('div');
	document.body.appendChild(target);
	apps.push(new Videos({ target, props: { linkedItem }, context: new Map([['i18n', writable({ t: (s: string) => s })]]) }));
	await sleep(30);
	return target;
};

it('opens the same linked video again after its link was used up', async () => {
	api.getVideoPage.mockImplementation(async (_token, opts) => ({
		items: opts.id === 'again' ? [{ id: 'again', title: 'clip', name: 'a.mp4', url: '/again.mp4' }] : [], next: null
	}));
	await mount('again');
	const player = () => document.querySelector('video[src="/again.mp4"]');
	await vi.waitFor(() => expect(player()).toBeTruthy());
	document.querySelector<HTMLButtonElement>('button[aria-label="关闭"]')!.click();
	await vi.waitFor(() => expect(player()).toBeFalsy());
	const app = apps[apps.length - 1];
	app.$set({ linkedItem: '' });
	await sleep(10);
	app.$set({ linkedItem: 'again' });
	await vi.waitFor(() => expect(player()).toBeTruthy());
});

it('opens a linked finished video even when it is outside the first library page', async () => {
	api.getVideoPage.mockImplementation(async (_token, opts) => ({
		items: opts.id === 'older' ? [{ id: 'older', title: 'older clip', name: 'old.mp4', url: '/old.mp4' }] : [], next: null
	}));
	await mount('older');
	const player = () => document.querySelector<HTMLVideoElement>('video[src="/old.mp4"]');
	await vi.waitFor(() => expect(player()).toBeTruthy());
	api.redrawVideoCover.mockResolvedValue({ id: 'older', coverStatus: 'generating' });
	api.getVideoCovers.mockResolvedValue([{ id: 'older', coverStatus: 'ready', cover: '/older-poster.jpg' }]);
	vi.useFakeTimers();
	try {
		const redraw = Array.from(document.querySelectorAll('button')).find(b => b.textContent?.trim() === '生成封面');
		redraw!.click();
		await vi.advanceTimersByTimeAsync(8100);
		expect(player()?.getAttribute('poster')).toBe('/older-poster.jpg');
	} finally { vi.useRealTimers(); }
});

// 谁来做 is a select
const pickMaker = async (target: any, key: string) => {
	const select = target.querySelector('[data-video-maker-select]');
	select.value = key;
	select.dispatchEvent(new Event('change'));
	await sleep(10);
};

const typeIdea = async (target: any, text: string) => {
	const box = target.querySelector('[data-video-idea]');
	box.value = text;
	box.dispatchEvent(new Event('input'));
	await sleep(10);
};

const prepJob = (extra: Record<string, unknown> = {}) => ({
	id: 'job1',
	kind: 'video',
	status: 'done',
	idea: '用 30 秒讲讲番茄工作法',
	steps: [],
	run: null,
	result: {
		idea: '增强后的需求：开场一个番茄钟倒计时……',
		notes: '- 番茄工作法由 Francesco Cirillo 在 1980 年代末提出',
		sources: [{ n: 1, title: '番茄工作法 - 百科', url: 'https://example.com/pomodoro' }],
		run: { kind: 'answer', chatId: 'c1', href: '/answer/c1', label: '精答' }
	},
	error: '',
	model: 'gpt-chat',
	createdAt: 1,
	...extra
});

describe('Videos 提示词增强', () => {
	it('starts the enhancement and sends the brief at once: the chat waits for it, not this page', async () => {
		api.getVideoPage.mockResolvedValue({ items: [], next: null });
		const id = 'a'.repeat(32);
		prepApi.startStudioPrep.mockResolvedValue(prepJob({ id, status: 'running', result: null }));
		const target = await mount();
		await typeIdea(target, '用 30 秒讲讲番茄工作法');
		expect(target.querySelector('[data-video-status]').textContent).toContain('先增强需求再制作');
		target.querySelector('[data-video-workbench]').dispatchEvent(new Event('submit'));
		await sleep(30);
		const form = prepApi.startStudioPrep.mock.calls[0][1];
		expect(form).toMatchObject({ kind: 'video', idea: '用 30 秒讲讲番茄工作法', research: true, deeper: true });
		expect(form.settings).toContain('做法：自动');
		expect(form.settings).toContain('时长：约 30 秒');
		// no waiting here: nobody polls the job, the task starts at once
		expect(prepApi.getStudioPrep).not.toHaveBeenCalled();
		expect(api.startVideoTask).toHaveBeenCalledTimes(1);
		const text = sent().text;
		expect(text).toContain(`## 想要的视频\n用 30 秒讲讲番茄工作法\n\n（制作前准备：HaloWebUI 正在增强需求，编号 ${id}）`);
		expect(text).toContain('MEDIA:」紧跟成片');
	});

	it('sends an enhancement read first as it is, with the user\'s words, the facts and their sources', async () => {
		api.getVideoPage.mockResolvedValue({ items: [], next: null });
		prepApi.startStudioPrep.mockResolvedValue(prepJob());
		const target = await mount();
		await typeIdea(target, '用 30 秒讲讲番茄工作法');
		target.querySelector('[data-video-enhance]').click();
		await sleep(30);
		target.querySelector('[data-video-workbench]').dispatchEvent(new Event('submit'));
		await sleep(30);
		const text = sent().text;
		expect(text).toContain('## 想要的视频\n增强后的需求');
		expect(text).toContain('## 用户原话');
		expect(text).toContain('## 资料与依据');
		expect(text).toContain('Francesco Cirillo');
		expect(text).toContain('精答结论：HaloWebUI /answer/c1');
		expect(text).toContain('1. 番茄工作法 - 百科 https://example.com/pomodoro');
		expect(text).not.toContain('制作前准备');
	});

	it('goes on from the words as written when the enhancement fails', async () => {
		api.getVideoPage.mockResolvedValue({ items: [], next: null });
		prepApi.startStudioPrep.mockRejectedValue({ status: 422, detail: '没有可用来增强的文本模型' });
		const target = await mount();
		await typeIdea(target, '做个片头');
		target.querySelector('[data-video-workbench]').dispatchEvent(new Event('submit'));
		await sleep(30);
		// 联网搜索 / 精答讨论 are the enhancer's call when needed: always allowed
		expect(prepApi.startStudioPrep.mock.calls[0][1]).toMatchObject({ research: true, deeper: true });
		expect(toasts.warning).toHaveBeenCalledWith('没有可用来增强的文本模型，按原文制作');
		const text = sent().text;
		expect(text).toContain('## 想要的视频\n做个片头');
		expect(text).not.toContain('## 用户原话');
	});

	it('「增强」 puts the enhanced text in the box to read first, with a way back', async () => {
		api.getVideoPage.mockResolvedValue({ items: [], next: null });
		prepApi.startStudioPrep.mockResolvedValue(prepJob({ status: 'running', result: null, steps: [{ key: 'plan', label: '分析需求', status: 'running' }] }));
		prepApi.getStudioPrep.mockResolvedValue(prepJob());
		const target = await mount();
		await typeIdea(target, '用 30 秒讲讲番茄工作法');
		target.querySelector('[data-video-enhance]').click();
		await sleep(30);
		expect(target.querySelector('[data-studio-prep="running"]')).toBeTruthy();
		expect(target.querySelector('[data-studio-prep-step="plan"]').textContent).toContain('分析需求');
		expect(target.querySelector('[data-video-start]').disabled).toBe(true);
		await sleep(1700);
		expect(target.querySelector('[data-video-idea]').value).toContain('增强后的需求');
		expect(target.querySelector('[data-studio-prep="done"]').textContent).toContain('参考了精答结论');
		expect(api.startVideoTask).not.toHaveBeenCalled();
		// 开始制作 now sends it as it is: no second enhancement
		target.querySelector('[data-video-workbench]').dispatchEvent(new Event('submit'));
		await sleep(30);
		expect(prepApi.startStudioPrep).toHaveBeenCalledTimes(1);
		expect(sent().text).toContain('增强后的需求');
	}, 10000);

	it('undoes the enhancement, with no switches to set', async () => {
		api.getVideoPage.mockResolvedValue({ items: [], next: null });
		prepApi.startStudioPrep.mockResolvedValue(prepJob());
		const target = await mount();
		await typeIdea(target, '用 30 秒讲讲番茄工作法');
		target.querySelector('[data-video-enhance]').click();
		await sleep(30);
		target.querySelector('[data-studio-prep-undo]').click();
		await sleep(10);
		expect(target.querySelector('[data-video-idea]').value).toBe('用 30 秒讲讲番茄工作法');
		expect(target.querySelector('[data-studio-prep]')).toBeFalsy();
		expect(target.querySelector('[data-video-prep-options]')).toBeFalsy();
		expect(target.querySelector('[data-video-prep]')).toBeFalsy();
	});
});

describe('Videos 视频剧本流程', () => {
	it('does not submit while the saved script approval is still loading', async () => {
		api.getVideoPage.mockResolvedValue({ items: [], next: null });
		let finish!: (state: unknown) => void;
		prepApi.getStudioFlow.mockReturnValue(new Promise((resolve) => (finish = resolve)));
		prepApi.startStudioPrep.mockResolvedValue(prepJob());
		const target = await mount();
		await typeIdea(target, '等我拍板后再制作');
		const form = target.querySelector('[data-video-workbench]');
		form.dispatchEvent(new Event('submit'));
		const shortcut = Object.assign(new Event('keydown'), { key: 'Enter', ctrlKey: true });
		target.querySelector('[data-video-idea]').dispatchEvent(shortcut);
		await sleep(10);
		expect(prepApi.startStudioPrep).not.toHaveBeenCalled();
		expect(api.startVideoTask).not.toHaveBeenCalled();
		expect(target.querySelector('[data-video-start]').disabled).toBe(true);

		finish({ flow: { writer: '', reviewer: '', approval: 'user' } });
		await sleep(10);
		expect(target.querySelector('[data-video-start]').disabled).toBe(false);
		expect(target.querySelector('[data-video-start]').textContent).toContain('先写剧本');
		form.dispatchEvent(new Event('submit'));
		await sleep(20);
		expect(target.querySelector('[data-video-idea]').value).toBe(prepJob().result.idea);
		expect(api.startVideoTask).not.toHaveBeenCalled();
	});

	it('「我来拍板」: 开始制作 writes the script here first; the user asks for changes, then approves', async () => {
		api.getVideoPage.mockResolvedValue({ items: [], next: null });
		prepApi.getStudioFlow.mockResolvedValue({ flow: { writer: 'runner:officlaude', reviewer: 'runner:codex', approval: 'user' } });
		const reviewed = prepJob({
			result: { ...prepJob().result, by: 'officlaude', review: { verdict: 'revise', summary: '钩子弱', issues: ['开场换成反差'], by: 'codex', applied: true } }
		});
		prepApi.startStudioPrep.mockResolvedValueOnce(reviewed);
		const target = await mount();
		await typeIdea(target, '用 30 秒讲讲番茄工作法');
		expect(target.querySelector('[data-video-script-flow]').textContent).toContain('剧本：officlaude 写 · codex 复核 · 你拍板');
		expect(target.querySelector('[data-video-start]').textContent).toContain('先写剧本');
		expect(target.querySelector('[data-video-status]').textContent).toContain('先写剧本给你确认');
		target.querySelector('[data-video-workbench]').dispatchEvent(new Event('submit'));
		await sleep(30);
		// the script is in the box, nothing is made yet
		expect(api.startVideoTask).not.toHaveBeenCalled();
		expect(target.querySelector('[data-video-idea]').value).toContain('增强后的需求');
		expect(target.querySelector('[data-studio-prep="done"]').textContent).toContain('codex 复核 1 条意见已改');
		expect(target.querySelector('[data-studio-prep-review="revise"]').textContent).toContain('开场换成反差');
		expect(target.querySelector('[data-video-start]').textContent).toContain('开始制作');

		// 按意见改: the box's script, the words and the earlier result go to the writer
		prepApi.startStudioPrep.mockResolvedValueOnce(prepJob({ result: { ...reviewed.result, idea: '改过的剧本：结尾更燃', by: 'officlaude', review: undefined } }));
		const revise = target.querySelector('[data-video-script-revise]');
		expect(revise.disabled).toBe(true);
		const feedback = target.querySelector('[data-video-script-feedback]');
		feedback.value = '结尾更燃一点';
		feedback.dispatchEvent(new Event('input'));
		await sleep(10);
		revise.click();
		await sleep(30);
		const form = prepApi.startStudioPrep.mock.calls[1][1];
		expect(form).toMatchObject({ kind: 'video', idea: '用 30 秒讲讲番茄工作法', feedback: '结尾更燃一点' });
		expect(form.draft).toContain('增强后的需求');
		expect(form.previous.sources[0].url).toBe('https://example.com/pomodoro');
		expect(target.querySelector('[data-video-idea]').value).toBe('改过的剧本：结尾更燃');
		expect(target.querySelector('[data-video-script-feedback]').value).toBe('');
		expect(api.startVideoTask).not.toHaveBeenCalled();

		// 开始制作 now is the go-ahead: the approved script goes as it is, no new enhancement
		target.querySelector('[data-video-workbench]').dispatchEvent(new Event('submit'));
		await sleep(30);
		expect(prepApi.startStudioPrep).toHaveBeenCalledTimes(2);
		expect(sent().text).toContain('## 想要的视频\n改过的剧本：结尾更燃');
		expect(sent().text).not.toContain('制作前准备');
	});

	it('automatic approval keeps today\'s flow: the enhancement runs on the server and the brief goes at once', async () => {
		api.getVideoPage.mockResolvedValue({ items: [], next: null });
		prepApi.getStudioFlow.mockResolvedValue({ flow: { writer: 'hermes:gpt-chat', reviewer: '', approval: 'auto' } });
		const target = await mount();
		await typeIdea(target, '做个片头');
		expect(target.querySelector('[data-video-script-flow]').textContent).toContain('剧本：gpt-chat 写 · 自动交给制作');
		expect(target.querySelector('[data-video-script-review]')).toBeFalsy();
		prepApi.startStudioPrep.mockResolvedValue(prepJob({ id: 'b'.repeat(32), status: 'running', result: null }));
		target.querySelector('[data-video-workbench]').dispatchEvent(new Event('submit'));
		await sleep(30);
		expect(prepApi.startStudioPrep).toHaveBeenCalledTimes(1);
		expect(api.startVideoTask).toHaveBeenCalledTimes(1);
		expect(sent().text).toContain(`制作前准备：HaloWebUI 正在增强需求，编号 ${'b'.repeat(32)}`);
	});

	it('剧本流程 opens on the workbench; a saved choice is used at once, not while a script is written', async () => {
		api.getVideoPage.mockResolvedValue({ items: [], next: null });
		// the server's copy: what a save stored is what the next read returns
		let stored = { writer: 'hermes:gpt-chat', reviewer: '', approval: 'auto' };
		prepApi.getStudioFlow.mockImplementation(async () => ({ flow: { ...stored }, options: [] }));
		prepApi.setStudioFlow.mockReset();
		prepApi.setStudioFlow.mockImplementation(async (_token: string, _kind: string, next: typeof stored) => {
			stored = { ...next };
			return { flow: { ...stored }, options: [] };
		});
		const target = await mount();
		await typeIdea(target, '用 30 秒讲讲番茄工作法');
		await vi.waitFor(() => expect(target.querySelector('[data-video-script-flow]').textContent).toContain('自动交给制作'));
		target.querySelector('[data-video-script-flow]').click();
		const approval = () => document.querySelector<HTMLSelectElement>('[data-video-flow-dialog] select[data-select-stub="auto,user"]');
		await vi.waitFor(() => expect(approval()?.disabled).toBe(false));
		Array.from(approval()!.querySelectorAll('option')).forEach((option) => (option.selected = option.value === 'user'));
		approval()!.dispatchEvent(new Event('change'));
		await vi.waitFor(() => expect(prepApi.setStudioFlow).toHaveBeenCalledTimes(1));
		expect(prepApi.setStudioFlow.mock.calls[0].slice(1)).toEqual(['video', { writer: 'hermes:gpt-chat', reviewer: '', approval: 'user' }]);
		await vi.waitFor(() => expect(target.querySelector('[data-video-script-flow]').textContent).toContain('你拍板'));
		expect(target.querySelector('[data-video-start]').textContent).toContain('先写剧本');
		(document.querySelector('[data-video-flow-close]') as HTMLElement).click();
		await vi.waitFor(() => expect(document.querySelector('[data-video-flow-dialog]')).toBeFalsy());

		// while the script is being written the flow cannot change
		prepApi.startStudioPrep.mockImplementation(async () => prepJob({ status: 'running', result: null }));
		prepApi.getStudioPrep.mockImplementation(() => new Promise(() => {}));
		target.querySelector('[data-video-workbench]').dispatchEvent(new Event('submit'));
		await vi.waitFor(() => expect(target.querySelector('[data-video-script-flow]').disabled).toBe(true));
		target.querySelector('[data-video-script-flow]').click();
		await sleep(30);
		expect(document.querySelector('[data-video-flow-dialog]')).toBeFalsy();
	});

	it.each(['unreachable', 'unrecognized'])('requires a second click on the visible script when the flow is %s', async (failure) => {
		api.getVideoPage.mockResolvedValue({ items: [], next: null });
		if (failure === 'unreachable') prepApi.getStudioFlow.mockRejectedValue(new Error('offline'));
		else prepApi.getStudioFlow.mockResolvedValue({ flow: { approval: 'unexpected' } });
		prepApi.startStudioPrep.mockResolvedValue(prepJob());
		const target = await mount();
		await typeIdea(target, '不要默认跳过确认');
		expect(target.querySelector('[data-video-script-flow]')).toBeFalsy();
		expect(target.querySelector('[data-video-flow]').textContent).toContain('先由你确认剧本');
		const form = target.querySelector('[data-video-workbench]');
		form.dispatchEvent(new Event('submit'));
		await sleep(20);
		expect(api.startVideoTask).not.toHaveBeenCalled();
		expect(target.querySelector('[data-video-idea]').value).toBe(prepJob().result.idea);
		form.dispatchEvent(new Event('submit'));
		await sleep(20);
		expect(api.startVideoTask).toHaveBeenCalledTimes(1);
		expect(sent().text).toContain(prepJob().result.idea);
		expect(prepApi.startStudioPrep).toHaveBeenCalledTimes(1);
	});
});

describe('Videos', () => {
	it('starts the brief in a new Hermes chat from here, with a runner in front when one is picked', async () => {
		api.getVideoPage.mockResolvedValue({ items: [], next: null });
		const target = await mount();
		const start = target.querySelector('[data-video-start]');
		expect(start.disabled).toBe(true);
		await typeIdea(target, '用 30 秒讲讲番茄工作法');
		expect(start.disabled).toBe(false);
		await pickMaker(target, 'codex');
		expect(target.querySelector('[data-video-brief] pre').textContent).toContain('做法：自动');
		target.querySelector('[data-video-workbench]').dispatchEvent(new Event('submit'));
		await sleep(10);
		expect(api.startVideoTask).toHaveBeenCalledTimes(1);
		const entry = sent();
		expect(entry).toMatchObject({ maker: 'codex', idea: '用 30 秒讲讲番茄工作法', files: [] });
		expect(entry.text.startsWith('/codex 请制作一个视频')).toBe(true);
		expect(entry.text).toContain('用 30 秒讲讲番茄工作法');
		// the choices are remembered for next time
		expect(JSON.parse(localStorage.getItem('halo.videoStudio.settings')!)).toMatchObject({ maker: 'codex', v: 4 });
		const again = await mount();
		expect(again.querySelector('[data-video-launch]').textContent).toContain('codex · 家里电脑');
	});

	it('makes the video to the MP3 the user uploads, and sends that music with the brief', async () => {
		api.getVideoPage.mockResolvedValue({ items: [], next: null });
		upload.uploadFileReliably.mockResolvedValue({ file: { id: 'm9' } });
		const target = await mount();
		await typeIdea(target, '用这首歌做旅行回顾');
		await dropOn(target.querySelector('[data-video-music]'), mp3());
		expect(upload.uploadFileReliably).toHaveBeenCalledTimes(1);
		expect(upload.uploadFileReliably.mock.calls[0][2]).toMatchObject({ process: false });
		expect(target.querySelector('[data-video-music-picked]').getAttribute('data-video-music-picked')).toBe('m9');
		expect(target.querySelector('[data-video-music-picked]').textContent).toContain('2:43');
		expect(target.querySelector('[data-video-music-player]')).toBeTruthy();
		const brief = () => target.querySelector('[data-video-brief] pre').textContent;
		// the music decides the length: as long as the music by default
		expect(brief()).toContain('时长：跟背景音乐一样长（2:43）');
		expect(brief()).toContain('音乐文件：夏日.mp3（2:43）');
		expect(brief()).toContain('--check-music');
		// the read-outs beside 开始制作 say it
		expect(target.querySelector('[data-video-launch]').textContent).toContain('跟音乐 2:43 · 配乐已定');
		// a length chip cuts the music to it; 「跟音乐一样长」 goes back
		target.querySelector('[data-video-length="60"]').click();
		await sleep(10);
		expect(brief()).toContain('"music_fit": "trim", "seconds": 60');
		expect(target.querySelector('[data-video-music-fit="trim"]').textContent).toContain('1 分钟');
		target.querySelector('[data-video-music-fit="full"]').click();
		await sleep(10);
		expect(brief()).toContain('"music_fit": "full"');
		// 「跟随音乐」 among the lengths does the same
		target.querySelector('[data-video-length="60"]').click();
		await sleep(10);
		expect(brief()).toContain('"music_fit": "trim"');
		const follow = target.querySelector('[data-video-length="music"]');
		expect(follow.textContent).toContain('跟随音乐（2:43）');
		follow.click();
		await sleep(10);
		expect(brief()).toContain('"music_fit": "full"');
		expect(brief()).not.toContain('长视频');
		target.querySelector('[data-video-workbench]').dispatchEvent(new Event('submit'));
		await sleep(10);
		const entry = sent();
		expect(entry.files).toEqual([{ id: 'm9', name: '夏日.mp3', type: 'file' }]);
		expect(entry.text).toContain('## 背景音乐');
		expect(entry.text).not.toContain('参考附件');
		expect(JSON.parse(localStorage.getItem('halo.videoStudio.settings')!)).toMatchObject({ musicFit: 'full' });
	});

	it('refuses background music that is not a playable MP3, and waits for an upload', async () => {
		api.getVideoPage.mockResolvedValue({ items: [], next: null });
		const target = await mount();
		const area = target.querySelector('[data-video-music]');
		await dropOn(area, new File([new Uint8Array([1, 2, 3])], 'song.ogg', { type: 'audio/ogg' }));
		await dropOn(area, mp3('fake.mp3', [0x3c, 0x68, 0x74, 0x6d]));
		// a WAV that is really an MP3, an M4A that is really a web page
		await dropOn(area, new File([new Uint8Array([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 0, 0, 0])], 'song.wav', { type: 'audio/wav' }));
		await dropOn(area, new File([new TextEncoder().encode('<html><body>hi</body>')], 'song.m4a', { type: 'audio/mp4' }));
		expect(toasts.error.mock.calls.map((c) => c[0])).toEqual(['音频只支持 MP3、M4A、WAV 文件', '文件内容不是 MP3', '文件内容不是 WAV', '文件内容不是 M4A']);
		(globalThis as any).URL.createObjectURL = () => 'blob:broken';
		await dropOn(area, mp3('坏的.mp3'));
		expect(toasts.error).toHaveBeenLastCalledWith('「坏的.mp3」放不出来，换一个 MP3、M4A 或 WAV 试试');
		expect(upload.uploadFileReliably).not.toHaveBeenCalled();
		expect(target.querySelector('[data-video-music-picked]')).toBeFalsy();
		(globalThis as any).URL.createObjectURL = () => 'blob:local';
		// while it uploads the video cannot start
		upload.uploadFileReliably.mockReturnValue(new Promise(() => {}));
		await typeIdea(target, '做个片头');
		await dropOn(area, mp3());
		expect(target.querySelector('[data-video-start]').disabled).toBe(true);
		expect(target.querySelector('[data-video-blocked]').textContent).toContain('背景音乐还在上传');
		target.querySelector('[data-video-music-remove]').click();
		await sleep(10);
		expect(target.querySelector('[data-video-start]').disabled).toBe(false);
	});

	it('blocks launch and script prep during validation and only uploads the newest selection', async () => {
		api.getVideoPage.mockResolvedValue({ items: [], next: null });
		upload.uploadFileReliably.mockImplementation(async (_token, file: File) => ({ file: { id: file.name === 'B.mp3' ? 'chosen-b' : 'wrong' } }));
		const finish: (() => void)[] = [];
		const AudioBefore = globalThis.Audio;
		globalThis.Audio = class extends FakeAudio {
			set src(_src: string) {
				const complete = this.onloadedmetadata;
				finish.push(() => { this.duration = 20; complete?.(); });
			}
		} as unknown as typeof Audio;
		try {
			const target = await mount();
			await typeIdea(target, '配乐测试');
			const area = target.querySelector('[data-video-music]')!;
			await dropOn(area, mp3('A.mp3'));
			expect(finish).toHaveLength(1);
			expect(target.querySelector<HTMLButtonElement>('[data-video-start]')!.disabled).toBe(true);
			expect(target.querySelector<HTMLButtonElement>('[data-video-enhance]')!.disabled).toBe(true);
			target.querySelector('[data-video-workbench]')!.dispatchEvent(new Event('submit'));
			expect(prepApi.startStudioPrep).not.toHaveBeenCalled();
			expect(api.startVideoTask).not.toHaveBeenCalled();

			await dropOn(area, mp3('B.mp3'));
			expect(finish).toHaveLength(2);
			finish[1]();
			await sleep(10);
			finish[0]();
			await sleep(10);
			expect(upload.uploadFileReliably.mock.calls.map((call) => call[1].name)).toEqual(['B.mp3']);
			expect(target.querySelector('[data-video-music-picked]')?.getAttribute('data-video-music-picked')).toBe('chosen-b');
			expect(target.querySelector<HTMLButtonElement>('[data-video-start]')!.disabled).toBe(false);
			expect(toasts.error).not.toHaveBeenCalled();
		} finally { globalThis.Audio = AudioBefore; }
	});

	it('removing a busy upload and choosing a library song aborts an old upload and ignores a late successful response', async () => {
		api.getVideoPage.mockResolvedValue({ items: [], next: null });
		api.getMusicFiles.mockResolvedValue([{ id: 'saved', name: 'saved.mp3', size: 64, createdAt: 1 }]);
		let settleUpload!: (value: { file: { id: string } }) => void;
		upload.uploadFileReliably.mockImplementation(() => new Promise((resolve) => { settleUpload = resolve; }));
		const target = await mount();
		await dropOn(target.querySelector('[data-video-music]'), mp3('old.mp3'));
		const signal = upload.uploadFileReliably.mock.calls[0][2].signal as AbortSignal;
		(target.querySelector('[data-video-music-remove]') as HTMLButtonElement).click();
		await sleep(10);
		(target.querySelector('[data-video-music-pick="saved"]') as HTMLButtonElement).click();
		expect(signal.aborted).toBe(true);
		settleUpload({ file: { id: 'obsolete' } });
		await sleep(15);
		expect(target.querySelector('[data-video-music-picked]')?.getAttribute('data-video-music-picked')).toBe('saved');
		expect(toasts.error).not.toHaveBeenCalled();
	});

	it.each(['leave', 'switch account'])('drops a file still being read on %s', async (action) => {
		api.getVideoPage.mockResolvedValue({ items: [], next: null });
		const target = await mount();
		const file = mp3('slow.mp3');
		let finish!: (value: ArrayBuffer) => void;
		const bytes = new Promise<ArrayBuffer>((resolve) => { finish = resolve; });
		Object.defineProperty(file, 'slice', { value: () => ({ arrayBuffer: () => bytes }) });
		await dropOn(target.querySelector('[data-video-music]'), file);
		if (action === 'leave') apps.pop().$destroy();
		else stores.user.set({ id: 'u2', role: 'admin' });
		finish(new Uint8Array([0x49, 0x44, 0x33, 4]).buffer);
		await sleep(10);
		expect(upload.uploadFileReliably).not.toHaveBeenCalled();
		expect(toasts.error).not.toHaveBeenCalled();
	});

	it('picks music uploaded before without a second audio probe, reads metadata from the player, and handles errors', async () => {
		api.getVideoPage.mockResolvedValue({ items: [], next: null });
		api.getMusicFiles.mockResolvedValue([
			{ id: 'm1', name: 'old.mp3', size: 1024, createdAt: 2 },
			{ id: 'm2', name: 'broken.mp3', size: 512, createdAt: 1 }
		]);
		const target = await mount();
		await typeIdea(target, '做个片头');
		target.querySelector('[data-video-music-pick="m1"]').click();
		await sleep(20);
		// Must not spawn a parallel new Audio() probe for the same URL (Chromium HTTP cache lock deadlock)
		expect(audioProbes).toBe(0);
		const player = target.querySelector('[data-video-music-player]');
		expect(player.getAttribute('src')).toBe('/api/v1/files/m1/content');
		Object.defineProperty(player, 'duration', { value: 163.6, configurable: true });
		player.dispatchEvent(new Event('loadedmetadata'));
		await sleep(10);
		expect(target.querySelector('[data-video-brief] pre').textContent).toContain('音乐文件：old.mp3（2:43）');
		target.querySelector('[data-video-music-remove]').click();
		await sleep(10);
		expect(target.querySelector('[data-video-brief] pre').textContent).not.toContain('背景音乐');
		expect(target.querySelector('[data-video-music-pick="m1"]')).toBeTruthy();
		// If the player itself fails to decode/fetch, clear the selection and report the error
		target.querySelector('[data-video-music-pick="m2"]').click();
		await sleep(10);
		target.querySelector('[data-video-music-player]').dispatchEvent(new Event('error'));
		await sleep(10);
		expect(target.querySelector('[data-video-music-picked]')).toBeFalsy();
		expect(toasts.error).toHaveBeenLastCalledWith('「broken.mp3」读不出来，换一首或重新上传');
	});

	it('says why it cannot start without a Hermes model', async () => {
		api.getVideoPage.mockResolvedValue({ items: [], next: null });
		stores.models.set([{ id: 'openai.gpt-chat', name: 'gpt-chat' }] as any);
		const target = await mount();
		await typeIdea(target, '做个片头');
		expect(target.querySelector('[data-video-start]').disabled).toBe(true);
		expect(target.querySelector('[data-video-blocked]').textContent).toContain('没有可用的 Hermes 模型');
		expect(target.querySelector('[data-video-no-hermes]').textContent).toContain('设置 → 模型接口');
	});

	it('tells a member without Hermes that the admin has to turn it on', async () => {
		api.getVideoPage.mockResolvedValue({ items: [], next: null });
		stores.user.set({ id: 'u2', role: 'user' });
		stores.models.set([{ id: 'openai.gpt-chat', name: 'gpt-chat' }]);
		const target = await mount();
		await typeIdea(target, '做个片头');
		expect(target.querySelector('[data-video-start]').disabled).toBe(true);
		expect(target.querySelector('[data-video-no-hermes]').textContent).toContain('需要管理员为你开通 Hermes');
		expect(target.querySelector('[data-video-blocked]').textContent).toContain('需要管理员为你开通 Hermes');
	});

	it('takes over a draft and its files handed from a chat', async () => {
		api.getVideoPage.mockResolvedValue({ items: [], next: null });
		sessionStorage.setItem(
			'halo.handoff',
			JSON.stringify({ to: 'video', text: '把这些照片做成旅行回顾', models: [], files: [{ id: 'p1', name: 'a.jpg', type: 'image' }, { id: 'm1', name: 'bgm.mp3', type: 'file' }], context: '', from: { kind: 'chat', id: 'c1', title: '旅行' }, at: Date.now() })
		);
		const target = await mount();
		expect(target.querySelector('[data-video-idea]').value).toBe('把这些照片做成旅行回顾');
		expect(target.querySelectorAll('[data-video-attachments] img').length).toBe(1);
		expect(target.querySelector('[data-video-brief] pre').textContent).toContain('1 个图片、1 个音频');
		expect(target.querySelector('[data-handoff-back="chat"]').getAttribute('href')).toBe('/c/c1');
	});

	it('searches the server by the displayed video title, not just cards on screen', async () => {
		api.getVideoPage
			.mockResolvedValueOnce({ items: [video(2)], next: 'older-page' })
			.mockResolvedValueOnce({ items: [video(1, { name: 'final.mp4', runTitle: '睡眠质量' })], next: null });
		const target = await mount();
		target.querySelector<HTMLButtonElement>('[data-video-tab="library"]')!.click();
		await vi.waitFor(() => expect(target.querySelector('[data-video-card="video_2"]')).toBeTruthy());
		const search = target.querySelector<HTMLInputElement>('[data-video-search]')!;
		expect(search.getAttribute('aria-label')).toContain('标题或文件名');
		search.value = ' 睡眠质量 ';
		search.dispatchEvent(new Event('input'));
		await vi.waitFor(() => expect(target.querySelector('[data-video-card="video_1"]')?.textContent).toContain('睡眠质量'));
		expect(api.getVideoPage).toHaveBeenLastCalledWith('token', { limit: 24, q: '睡眠质量' });
		expect(target.querySelector('[data-video-card="video_2"]')).toBeFalsy();
	});

	it('lists the library a page at a time and takes a video out', async () => {
		api.getVideoPage
			.mockResolvedValueOnce({ items: [video(3, { chatId: 'c9', chatTitle: '番茄工作法', origin: 'runner' }), video(2)], next: 'cursor-1' })
			.mockResolvedValueOnce({ items: [video(1)], next: null });
		const target = await mount();
		target.querySelector('[data-video-tab="library"]').click();
		await sleep(20);
		const cards = () => [...target.querySelectorAll('[data-video-card]')].map((el: any) => el.getAttribute('data-video-card'));
		expect(cards()).toEqual(['video_3', 'video_2']);
		expect(target.querySelector('[data-video-card="video_3"]').textContent).toContain('番茄工作法');
		expect(target.querySelector('[data-video-card="video_3"]').textContent).toContain('runner');
		expect(target.querySelector('[data-video-card="video_3"] [data-video-chat]').getAttribute('href')).toBe('/c/c9');
		expect(target.querySelector('[data-video-card="video_2"] [data-video-chat]')).toBeFalsy();
		target.querySelector('[data-load-more-button]').click();
		await sleep(20);
		expect(api.getVideoPage).toHaveBeenLastCalledWith(expect.anything(), { limit: 24, before: 'cursor-1', q: '' });
		expect(cards()).toEqual(['video_3', 'video_2', 'video_1']);
		target.querySelector('[data-video-delete="video_2"]').click();
		await sleep(20);
		// it asks first: the file goes for good
		expect(api.deleteLibraryVideo).not.toHaveBeenCalled();
		expect(document.body.textContent).toContain('删除视频文件');
		await confirmDelete();
		expect(api.deleteLibraryVideo).toHaveBeenCalledWith(expect.anything(), 'video_2', true);
		expect(cards()).toEqual(['video_3', 'video_1']);
	});

	it.each(['done', 'background'] as const)('keeps later pages and their cursor when a version arrives (%s)', async (state) => {
		api.getVideoTasks.mockResolvedValueOnce([videoTask()]).mockResolvedValue([
			videoTask({ state, videos: state === 'background' ? [video(4)] : [] })
		]);
		api.getVideoPage
			.mockResolvedValueOnce({ items: [video(3)], next: 'first' })
			.mockResolvedValueOnce({ items: [video(2)], next: 'second' })
			.mockResolvedValueOnce({ items: [video(4), video(3)], next: 'fresh' })
			.mockResolvedValueOnce({ items: [video(1)], next: null });
		const target = await mount();
		target.querySelector('[data-video-tab="library"]').click();
		await sleep(20);
		target.querySelector('[data-load-more-button]').click();
		await sleep(20);
		Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
		document.dispatchEvent(new Event('visibilitychange'));
		await sleep(30);
		expect([...target.querySelectorAll('[data-video-card]')].map((el) => el.getAttribute('data-video-card')))
			.toEqual(['video_4', 'video_3', 'video_2']);
		target.querySelector('[data-load-more-button]').click();
		await sleep(20);
		expect(api.getVideoPage).toHaveBeenLastCalledWith(expect.anything(), { limit: 24, before: 'second', q: '' });
	});

	it('polls a pending cover on page two by ID and stops after its terminal receipt', async () => {
		api.getVideoPage.mockResolvedValueOnce({ items: Array.from({length: 24}, (_, i) => video(i+1)), next: 'page2' })
			.mockResolvedValueOnce({ items: [video(25, {coverStatus: 'generating'})], next: null });
		api.getVideoCovers.mockResolvedValue([{id:'video_25', cover:'/poster25', coverStatus:'ready'}]);
		const target = await mount();
		target.querySelector('[data-video-tab="library"]').click();
		await sleep(25);
		vi.useFakeTimers();
		try {
			target.querySelector('[data-load-more-button]').click();
			await vi.advanceTimersByTimeAsync(50);
			expect(target.querySelector('[data-video-cover-drawing="video_25"]')).toBeTruthy();
			await vi.advanceTimersByTimeAsync(8001);
			expect(api.getVideoCovers).toHaveBeenCalledWith('token', ['video_25']);
			expect(target.querySelector('[data-video-cover="video_25"]')?.getAttribute('src')).toBe('/poster25');
			await vi.advanceTimersByTimeAsync(16001);
			expect(api.getVideoCovers).toHaveBeenCalledTimes(1);
			expect(api.getVideoPage).toHaveBeenCalledTimes(2);
		} finally { vi.useRealTimers(); }
	});

	it('shows a video by its cover, plays it with the cover as poster and draws a new one', async () => {
		api.getVideoPage.mockResolvedValue({
			items: [
				video(5, { cover: '/api/v1/files/cv5/content', coverStatus: 'ready', title: '笑一笑' }),
				video(4, { coverStatus: 'generating' })
			],
			next: null
		});
		api.redrawVideoCover.mockResolvedValue(video(5, { coverStatus: 'generating' }));
		const target = await mount();
		target.querySelector('[data-video-tab="library"]').click();
		await sleep(20);
		const withCover = target.querySelector('[data-video-card="video_5"]');
		expect(withCover.querySelector('[data-video-cover="video_5"]').getAttribute('src')).toBe('/api/v1/files/cv5/content');
		expect(withCover.querySelector('video')).toBeFalsy();
		const drawing = target.querySelector('[data-video-card="video_4"]');
		// no cover yet: its first frame as a picture, the video itself is not fetched
		expect(drawing.querySelector('video')).toBeFalsy();
		expect(drawing.querySelector('[data-video-thumb="video_4"]').getAttribute('src')).toBe('/api/v1/video-studio/thumb/f4');
		expect(drawing.querySelector('[data-video-cover-drawing="video_4"]').textContent).toContain('封面生成中');
		withCover.querySelector('button').click();
		await sleep(20);
		const player = document.querySelector('video[autoplay]') as HTMLVideoElement;
		expect(player.getAttribute('poster')).toBe('/api/v1/files/cv5/content');
		expect(document.querySelector('[data-video-cover-download]').getAttribute('href')).toBe('/api/v1/files/cv5/content');
		const redraw = document.querySelector('[data-video-cover-redraw]') as HTMLButtonElement;
		expect(redraw.textContent).toContain('重新生成封面');
		redraw.click();
		await sleep(20);
		expect(api.redrawVideoCover).toHaveBeenCalledWith('token', 'video_5');
		expect(redraw.disabled).toBe(true);
		expect(redraw.textContent).toContain('封面生成中');
	});

	it('shows a video from a run started on Telegram by its task, runner and platform', async () => {
		api.getVideoPage.mockResolvedValue({
			items: [video(7, { origin: 'runner', runner: 'codex', platform: 'telegram', runId: '20261015-224655-9fe3765e', runTitle: '生成一段视频，讲述长征', name: '长征_山河记得.mp4' })],
			next: null
		});
		const target = await mount();
		target.querySelector('[data-video-tab="library"]').click();
		await sleep(20);
		const card = target.querySelector('[data-video-card="video_7"]');
		expect(card.textContent).toContain('生成一段视频，讲述长征');
		expect(card.textContent).toContain('codex');
		expect(card.querySelector('[data-video-chat]')).toBeFalsy();
		const source = card.querySelector('[data-video-run]');
		expect(source.textContent.trim()).toBe('Telegram');
		expect(source.getAttribute('title')).toContain('20261015-224655-9fe3765e');
	});
});

describe('Videos art direction (2026-12-06: the maker picks it from the final script)', () => {
	it('shows no style choices: the look follows the script, and an old stored style is not sent', async () => {
		api.getVideoPage.mockResolvedValue({ items: [], next: null });
		prepApi.startStudioPrep.mockResolvedValueOnce(prepJob({ id: 'b'.repeat(32), status: 'running', result: null }));
		localStorage.setItem('halo.videoStudio.settings', JSON.stringify({ style: 'hanazi', customStyle: '暖色', appearance: '米白', v: 3 }));
		const target = await mount();
		for (const gone of ['[data-video-style]', '[data-video-style-grid]', '[data-video-style-sample]', '[data-video-appearance]', '[data-video-custom-style]', '[data-video-style-auto]'])
			expect([gone, !!target.querySelector(gone)]).toEqual([gone, false]);
		expect(target.querySelector('[data-video-art-auto]').textContent).toContain('画风随剧本');
		await typeIdea(target, '科普：一部手机里有多少种元素');
		expect(target.querySelector('[data-video-status]').textContent).toContain('画风按剧本自动选');
		target.querySelector('[data-video-workbench]').dispatchEvent(new Event('submit'));
		await sleep(20);
		expect(prepApi.startStudioPrep.mock.calls[0][1].settings).toContain('- 画风：自动（不是已定设置：剧本定稿后由制作者按剧本选');
		const text = sent().text;
		expect(text).toContain('美术方向：自动——剧本定稿后');
		for (const old of ['视觉风格', '轻漫综艺', '贴纸科普', '配色与外观偏好', '自定义。暖色'])
			expect([old, text.includes(old)]).toEqual([old, false]);
		const stored = JSON.parse(localStorage.getItem('halo.videoStudio.settings')!);
		expect('style' in stored || 'customStyle' in stored || 'appearance' in stored).toBe(false);
		expect(stored.v).toBe(4);
	});

	it('re-enhances after a settings change while retaining edited text and original requirements', async () => {
		api.getVideoPage.mockResolvedValue({ items: [], next: null });
		prepApi.startStudioPrep.mockResolvedValueOnce(prepJob());
		const target = await mount();
		await typeIdea(target, '介绍番茄工作法');
		target.querySelector('[data-video-enhance]').click();
		await sleep(30);
		await typeIdea(target, '增强后的需求：开场倒计时。手动补充：结尾留五秒总结。');
		target.querySelector('[data-video-length="60"]').click();
		await sleep(10);
		expect(target.querySelector('[data-video-prep-stale]').textContent).toContain('文字修改已保留');
		prepApi.startStudioPrep.mockResolvedValueOnce(prepJob({ id: 'b'.repeat(32), status: 'running', result: null }));
		target.querySelector('[data-video-workbench]').dispatchEvent(new Event('submit'));
		await sleep(20);
		expect(prepApi.startStudioPrep).toHaveBeenCalledTimes(2);
		const form = prepApi.startStudioPrep.mock.calls[1][1];
		expect(form.settings).toContain('时长：约 1 分钟');
		expect(form.idea).toContain('手动补充：结尾留五秒总结');
		expect(form.idea).toContain('用户原话：\n介绍番茄工作法');
		const text = sent().text;
		expect(text).toContain('时长：约 1 分钟');
		expect(text).toContain('## 设置已更新');
		expect(text).toContain('b'.repeat(32));
	});

	it('keeps changed settings when re-enhancement fails and does not rerun when only the maker changes', async () => {
		api.getVideoPage.mockResolvedValue({ items: [], next: null });
		prepApi.startStudioPrep.mockResolvedValueOnce(prepJob());
		const target = await mount();
		await typeIdea(target, '讲解工作法');
		target.querySelector('[data-video-enhance]').click();
		await sleep(30);
		await pickMaker(target, 'codex');
		expect(target.querySelector('[data-video-prep-stale]')).toBeFalsy();
		target.querySelector('[data-video-length="60"]').click();
		await sleep(10);
		prepApi.startStudioPrep.mockRejectedValueOnce({ status: 422, detail: '服务不可用' });
		target.querySelector('[data-video-workbench]').dispatchEvent(new Event('submit'));
		await sleep(20);
		const text = sent().text;
		expect(text).toContain('时长：约 1 分钟');
		expect(text).toContain('旧增强补充的风格、节奏不得覆盖当前设置');
		expect(text.startsWith('/codex ')).toBe(true);
	});

	it('uses one settings snapshot while background enhancement is being started', async () => {
		api.getVideoPage.mockResolvedValue({ items: [], next: null });
		let resolve!: (value: any) => void;
		prepApi.startStudioPrep.mockReturnValue(new Promise((r) => { resolve = r; }));
		const target = await mount();
		await typeIdea(target, '介绍工作法');
		target.querySelector('[data-video-workbench]').dispatchEvent(new Event('submit'));
		await sleep(10);
		target.querySelector('[data-video-length="60"]').click();
		await typeIdea(target, '下一条视频的需求');
		resolve(prepJob({ id: 'c'.repeat(32), status: 'running', result: null }));
		await sleep(20);
		const text = sent().text;
		expect(text).toContain('时长：约 30 秒');
		expect(text).toContain('介绍工作法');
		expect(text).not.toContain('下一条视频的需求');
	});
});

describe('Videos style edge cases', () => {
	it('re-enhances an old draft after a reference video is added, and follows the reference', async () => {
		api.getVideoPage.mockResolvedValue({ items: [], next: null });
		prepApi.startStudioPrep.mockResolvedValueOnce(prepJob());
		upload.uploadFileReliably.mockResolvedValue({ file: { id: 'ref1' } });
		const target = await mount();
		await typeIdea(target, '制作一个讲解');
		target.querySelector('[data-video-enhance]').click();
		await sleep(30);
		await dropOn(target.querySelector('[data-scifi-conduit]'), new File([new Uint8Array([1])], 'ref.mp4', { type: 'video/mp4' }));
		expect(target.querySelector('[data-video-start]').disabled).toBe(false);
		expect(target.querySelector('[data-video-prep-stale]').textContent).toContain('开始制作时会按新设置重新增强');
		target.querySelector('[data-video-workbench]').dispatchEvent(new Event('submit'));
		await sleep(10);
		expect(prepApi.startStudioPrep).toHaveBeenCalledTimes(2);
		const handoff = sent();
		expect(handoff.files).toContainEqual({ id: 'ref1', name: 'ref.mp4', type: 'file' });
		expect(handoff.text).toContain('重现这种风格');
		expect(handoff.text).toContain('## 设置已更新');
	});

	it('marks a manual result stale when settings changed while its start request was pending', async () => {
		api.getVideoPage.mockResolvedValue({ items: [], next: null });
		let resolve!: (value: unknown) => void;
		prepApi.startStudioPrep.mockReturnValue(new Promise((r) => { resolve = r; }));
		const target = await mount();
		await typeIdea(target, '解释太阳系');
		target.querySelector('[data-video-enhance]').click();
		await sleep(10);
		target.querySelector('[data-video-length="60"]').click();
		await sleep(10);
		resolve(prepJob());
		await sleep(20);
		expect(target.querySelector('[data-video-prep-stale]').textContent).toContain('制作设置已变更');
		expect(prepApi.startStudioPrep.mock.calls[0][1].settings).toContain('时长：约 30 秒');
		expect(target.querySelector('[data-video-brief] pre').textContent).toContain('时长：约 1 分钟');
	});

	it('does not hand off a brief that would truncate style or delivery instructions', async () => {
		api.getVideoPage.mockResolvedValue({ items: [], next: null });
		const target = await mount();
		await typeIdea(target, '长'.repeat(8000));
		expect(target.querySelector('[data-video-start]').disabled).toBe(true);
		target.querySelector('[data-video-workbench]').dispatchEvent(new Event('submit'));
		expect(api.startVideoTask).not.toHaveBeenCalled();
		expect(target.querySelector('[data-video-status]').textContent).toContain('请精简');
	});
});

describe('Videos 制作任务', () => {
	it('keeps a new task receipt when the initial task list arrives late', async () => {
		api.getVideoPage.mockResolvedValue({ items: [], next: null });
		let finish!: (tasks: ReturnType<typeof videoTask>[]) => void;
		const oldTask = videoTask({ chatId: 'older', state: 'failed' });
		api.getVideoTasks.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
			.mockResolvedValue([videoTask(), oldTask]);
		const page = await mount();
		await typeIdea(page, '做个新片头');
		page.querySelector('form[data-video-workbench]')!.dispatchEvent(new Event('submit'));
		await vi.waitFor(() => expect(page.querySelector('[data-video-task="chat-v1"]')).toBeTruthy());
		finish([oldTask]);
		await vi.waitFor(() => expect(page.querySelector('[data-video-task="older"]')).toBeTruthy());
		expect(page.querySelector('[data-video-task="chat-v1"]')?.getAttribute('data-video-task-state')).toBe('running');
		expect(api.startVideoTask).toHaveBeenCalledTimes(1);
	});

	it('keeps a confirmed stop when a visibility refresh returns the older running state', async () => {
		api.getVideoPage.mockResolvedValue({ items: [], next: null });
		let finish!: (tasks: ReturnType<typeof videoTask>[]) => void;
		const running = videoTask();
		const stopped = videoTask({ state: 'stopped' });
		api.getVideoTasks.mockResolvedValueOnce([running])
			.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
			.mockResolvedValue([stopped]);
		api.stopVideoTask.mockResolvedValue(stopped);
		const page = await mount();
		Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
		document.dispatchEvent(new Event('visibilitychange'));
		expect(api.getVideoTasks).toHaveBeenCalledTimes(2);
		page.querySelector<HTMLButtonElement>('[data-video-task-stop]')!.click();
		await vi.waitFor(() => expect(page.querySelector('[data-video-task-history-toggle]')).toBeTruthy());
		page.querySelector<HTMLButtonElement>('[data-video-task-history-toggle]')!.click();
		finish([running]);
		await sleep(20);
		expect(page.querySelector('[data-video-task="chat-v1"]')?.getAttribute('data-video-task-state')).toBe('stopped');
		expect(api.stopVideoTask).toHaveBeenCalledTimes(1);
	});

	it('does not regress the task card when two visibility refreshes finish out of order', async () => {
		api.getVideoPage.mockResolvedValue({ items: [], next: null });
		let finish!: (tasks: ReturnType<typeof videoTask>[]) => void;
		api.getVideoTasks.mockResolvedValueOnce([videoTask()])
			.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
			.mockResolvedValueOnce([videoTask({ state: 'failed' })]);
		const page = await mount();
		Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
		document.dispatchEvent(new Event('visibilitychange'));
		document.dispatchEvent(new Event('visibilitychange'));
		const state = () => page.querySelector('[data-video-task="chat-v1"]')?.getAttribute('data-video-task-state');
		await vi.waitFor(() => expect(state()).toBe('failed'));
		finish([videoTask()]);
		await sleep(20);
		expect(state()).toBe('failed');
		expect(api.getVideoTasks).toHaveBeenCalledTimes(3);
	});

	it('stays on the workbench: the task is followed here and leads to its chat', async () => {
		api.getVideoPage.mockResolvedValue({ items: [], next: null });
		const target = await mount();
		await typeIdea(target, '用 30 秒讲讲番茄工作法');
		target.querySelector('[data-video-workbench]').dispatchEvent(new Event('submit'));
		await sleep(30);
		expect(nav.goto).not.toHaveBeenCalled();
		const card = target.querySelector('[data-video-task="chat-v1"]');
		expect(card.getAttribute('data-video-task-state')).toBe('running');
		expect(card.querySelector('[data-video-task-chat]').getAttribute('href')).toBe('/c/chat-v1');
		expect(card.querySelector('[data-video-task-now]').textContent).toContain('film.py');
		expect(card.querySelector('[data-step="make"]').getAttribute('data-state')).toBe('active');
		expect(card.querySelector('[data-video-task-clock]').textContent).toContain('已用 1m');
		// the box is free for the next video; the settings stay
		expect(target.querySelector('[data-video-idea]').value).toBe('');
		expect(toasts.success).toHaveBeenCalled();
		// each click carries its own key: a resend of one request is not a second video
		const first = sent().client_key;
		expect(first).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
		await typeIdea(target, '再做一个');
		target.querySelector('[data-video-workbench]').dispatchEvent(new Event('submit'));
		await sleep(30);
		expect(api.startVideoTask).toHaveBeenCalledTimes(2);
		expect(sent().client_key).not.toBe(first);
	});

	it('says why it could not start, and keeps the words', async () => {
		api.getVideoPage.mockResolvedValue({ items: [], next: null });
		api.startVideoTask.mockRejectedValue({ status: 422, detail: '没有可用的 Hermes 模型' });
		const target = await mount();
		await typeIdea(target, '做个片头');
		target.querySelector('[data-video-workbench]').dispatchEvent(new Event('submit'));
		await sleep(30);
		expect(toasts.error).toHaveBeenCalledWith('没能开始制作：没有可用的 Hermes 模型');
		expect(target.querySelector('[data-video-idea]').value).toBe('做个片头');
		expect(target.querySelector('[data-video-tasks]')).toBeFalsy();
	});

	it('keeps the script and uploaded assets if the task was created but the turn could not start', async () => {
		api.getVideoPage.mockResolvedValue({ items: [], next: null });
		sessionStorage.setItem('halo.handoff', JSON.stringify({ to: 'video', text: '待制作的片头', files: [{ id: 'photo-a', name: 'a.jpg', type: 'image' }], at: Date.now() }));
		api.startVideoTask.mockResolvedValue(videoTask({ state: 'failed', error: '制作服务暂不可用', now: '制作服务暂不可用' }));
		const page = await mount();
		page.querySelector('[data-video-workbench]').dispatchEvent(new Event('submit'));
		await sleep(30);
		expect(api.startVideoTask).toHaveBeenCalledTimes(1);
		expect(toasts.success).not.toHaveBeenCalled();
		expect(toasts.error).toHaveBeenCalledWith(expect.stringContaining('制作服务暂不可用'));
		expect(page.querySelector('[data-video-task="chat-v1"]').getAttribute('data-video-task-state')).toBe('failed');
		expect(page.querySelector('[data-video-idea]').value).toBe('待制作的片头');
		expect(page.querySelector('[data-video-attachments] img').src).toContain('/files/photo-a/content');
		expect(JSON.parse(sessionStorage.getItem('halo.videoStudio.scriptDraft.v1::u1')!)).toMatchObject({
			idea: '待制作的片头', files: [{ id: 'photo-a' }]
		});
	});

	it('does not remove the saved draft when a failed create response arrives after leaving the studio', async () => {
		api.getVideoPage.mockResolvedValue({ items: [], next: null });
		let finish: (task: ReturnType<typeof videoTask>) => void;
		api.startVideoTask.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
		const page = await mount();
		await typeIdea(page, '保留这版');
		page.querySelector('[data-video-workbench]').dispatchEvent(new Event('submit'));
		await sleep(20);
		expect(api.startVideoTask).toHaveBeenCalledTimes(1);
		apps.pop().$destroy();
		finish!(videoTask({ state: 'failed', error: '启动失败' }));
		await sleep(10);
		expect(JSON.parse(sessionStorage.getItem('halo.videoStudio.scriptDraft.v1::u1')!).idea).toBe('保留这版');
	});

	it('plays an archived version without calling an active or stopped job complete', async () => {
		api.getVideoPage.mockResolvedValue({ items: [], next: null });
		const task = videoTask({ state: 'background', videos: [video(7)], runner: { runId: 'r', agent: 'codex' } });
		api.getVideoTasks.mockResolvedValue([task]);
		api.stopVideoTask.mockResolvedValue({ ...task, state: 'stopped' });
		const page = await mount();
		const card = page.querySelector('[data-video-task="chat-v1"]');
		expect(card.querySelector('[data-video-task-player]').getAttribute('src')).toBe('/api/v1/files/f7/content');
		expect(card.getAttribute('data-video-task-state')).toBe('background');
		card.querySelector('[data-video-task-stop]').click();
		await sleep(20);
		page.querySelector('[data-video-task-history-toggle]').click();
		await sleep(10);
		const stopped = page.querySelector('[data-video-task="chat-v1"]');
		expect(stopped.getAttribute('data-video-task-state')).toBe('stopped');
		expect(stopped.querySelector('[data-video-task-player]').getAttribute('src')).toBe('/api/v1/files/f7/content');
	});

	it('folds finished tasks by default, expands their videos and stops one at work', async () => {
		api.getVideoPage.mockResolvedValue({ items: [], next: null });
		api.getVideoTasks.mockResolvedValue([
			videoTask({ chatId: 'run1', id: 'run1', maker: 'codex', state: 'background', now: 'codex 在渲染', runner: { runId: 'r1', agent: 'codex', step: 12, startedAt: Math.floor(Date.now() / 1000) - 600 } }),
			videoTask({ chatId: 'ok1', id: 'ok1', state: 'done', now: '成片 1 个，已进视频库', endedAt: Math.floor(Date.now() / 1000), videos: [video(7, { cover: '/api/v1/files/cv7/content', coverStatus: 'ready' })] })
		]);
		api.stopVideoTask.mockResolvedValue(videoTask({ chatId: 'run1', id: 'run1', maker: 'codex', state: 'stopped', now: '已停止', endedIn: 'runner' }));
		const target = await mount();
		await sleep(20);
		const background = target.querySelector('[data-video-task="run1"]');
		expect(background.querySelector('[data-step="make"]').textContent).toContain('codex 制作');
		expect(background.querySelector('[data-step="make"]').getAttribute('data-state')).toBe('active');
		expect(background.querySelector('[data-video-task-facts]').textContent).toContain('codex 第 12 步');
		expect(target.querySelector('[data-video-task="ok1"]')).toBeFalsy();
		expect(target.querySelector('[data-video-task-player]')).toBeFalsy();
		const historyToggle = target.querySelector('[data-video-task-history-toggle]');
		expect(historyToggle.getAttribute('aria-expanded')).toBe('false');
		expect(historyToggle.textContent).toContain('（1）');
		historyToggle.click();
		await sleep(10);
		expect(historyToggle.getAttribute('aria-expanded')).toBe('true');
		const done = target.querySelector('[data-video-task="ok1"]');
		const player = done.querySelector('[data-video-task-player="video_7"]');
		expect(player.getAttribute('src')).toBe('/api/v1/files/f7/content'); // no #t=: the poster stays
		expect(player.getAttribute('poster')).toBe('/api/v1/files/cv7/content');
		expect(player.getAttribute('preload')).toBe('none'); // nothing fetched before play
		expect(done.querySelector('[data-video-task-cover]').getAttribute('href')).toBe('/api/v1/files/cv7/content');
		expect(done.querySelector('[data-step="video"]').getAttribute('data-state')).toBe('done');
		expect(done.querySelector('[data-video-task-stop]')).toBeFalsy();
		background.querySelector('[data-video-task-stop]').click();
		await sleep(20);
		expect(api.stopVideoTask).toHaveBeenCalledWith('token', 'run1', 'runner:r1');
		const stopped = target.querySelector('[data-video-task="run1"]');
		expect(stopped.getAttribute('data-video-task-state')).toBe('stopped');
		// stopped where it was: the step says stopped (not failed)
		expect(stopped.querySelector('[data-step="make"]').getAttribute('data-state')).toBe('stopped');
		expect(historyToggle.textContent).toContain('（2）');
		historyToggle.click();
		await sleep(10);
		expect(target.querySelector('[data-video-task="ok1"]')).toBeFalsy();
		expect(target.querySelector('[data-video-task="run1"]')).toBeFalsy();
	});

	it('MP3 做 MV: asks only the song, lyrics and frame; the MV form and its look are the maker\'s call', async () => {
		// An MV has no script approval, even when that setting has not loaded.
		prepApi.getStudioFlow.mockReturnValue(new Promise(() => {}));
		api.getVideoPage.mockResolvedValue({ items: [], next: null });
		upload.uploadFileReliably.mockResolvedValue({ file: { id: 'm9' } });
		const target = await mount();
		target.querySelector('[data-video-kind="mv"]').click();
		await sleep(10);
		expect(target.querySelector('[data-video-kind="mv"]').getAttribute('aria-checked')).toBe('true');
		for (const gone of ['[data-video-voice]', '[data-video-length]', '[data-video-prep-options]', '[data-video-music-fit]', '[data-video-mv-theme]', '[data-video-mv-visual]', '[data-video-jizura-style]'])
			expect([gone, !!target.querySelector(gone)]).toEqual([gone, false]);
		expect(target.querySelector('[data-video-auto-note]').textContent).toContain('分屏还是全屏动画');
		expect(target.querySelector('[data-video-status]').textContent).toContain('先选一首歌（MP3、M4A、WAV）');
		// a song by default: the song / poem choice sits under the kinds, the song's words unchanged
		expect(target.querySelector('[data-video-kind="mv"]').textContent).toContain('给一首歌或一段诗词朗诵做动画');
		expect(target.querySelector('[data-video-mv-content="song"]').getAttribute('aria-checked')).toBe('true');
		expect(target.querySelector('[data-video-lyrics-box]').textContent).toContain('歌词 · 可选');
		expect(target.querySelector('[data-video-flow]').textContent).toContain('歌和歌词');
		await dropOn(target.querySelector('[data-video-music]'), mp3('夏日回响.mp3'));
		const box = target.querySelector('[data-video-lyrics]');
		box.value = '[00:07.74]海风吹过夏天的屋檐\n[00:11.90]夕阳洒在操场边';
		box.dispatchEvent(new Event('input'));
		target.querySelector('[data-video-frame="16:9"]').click();
		await sleep(10);
		expect(target.querySelector('[data-video-status]').textContent).toContain('动画 MV（画风随歌、形式自动）');
		expect(target.querySelector('[data-video-art-auto]').textContent).toContain('画风随歌');
		target.querySelector('[data-video-workbench]').dispatchEvent(new Event('submit'));
		await sleep(20);
		expect(prepApi.startStudioPrep).not.toHaveBeenCalled(); // nothing to enhance
		const entry = sent();
		expect(entry.files).toEqual([{ id: 'm9', name: '夏日回响.mp3', type: 'file' }]);
		expect(entry.text).toContain('把这首歌做成动画 MV（MP4）');
		expect(entry.text).toContain('横屏左右分');
		expect(entry.text).toContain('hstack');
		expect(entry.text).toContain('美术方向：自动——按歌词意象');
		expect(entry.text).toContain('--theme 按歌曲选');
		expect(entry.text).toContain('带时间轴，直接用');
		expect(entry.text).toContain('## 歌词\n[00:07.74]海风吹过夏天的屋檐');
		expect(entry.text).toContain('## 发布标准');
		expect(entry.text).not.toContain('配音');
		expect(JSON.parse(localStorage.getItem('halo.videoStudio.settings')!)).toMatchObject({
			kind: 'mv',
			frame: '16:9'
		});
	});

	it('诗词: a poem read aloud (M4A) becomes a poem film; the choice stays across kinds', async () => {
		prepApi.getStudioFlow.mockReturnValue(new Promise(() => {}));
		api.getVideoPage.mockResolvedValue({ items: [], next: null });
		upload.uploadFileReliably.mockResolvedValue({ file: { id: 'p9' } });
		const target = await mount();
		expect(target.querySelector('[data-video-mv-contents]')).toBeFalsy(); // only for an MV
		target.querySelector('[data-video-kind="mv"]').click();
		await sleep(10);
		target.querySelector('[data-video-mv-content="poem"]').click();
		await sleep(10);
		expect(target.querySelector('[data-video-mv-content="poem"]').getAttribute('aria-checked')).toBe('true');
		const box = target.querySelector('[data-video-lyrics]');
		expect(target.querySelector('[data-video-lyrics-box]').textContent).toContain('诗文 · 建议填');
		expect(box.getAttribute('placeholder')).toBe('一行一句，可写题目和作者；不贴也行，会先识别再请你确认拿不准的字');
		expect(target.querySelector('[data-video-idea]').getAttribute('placeholder')).toContain('想要的感觉或画风（可不填）');
		expect(target.querySelector('[data-video-music]').textContent).toContain('朗诵音频');
		const flow = target.querySelector('[data-video-flow]').textContent;
		for (const part of ['诗和音频', '读懂诗意，对齐人声', '你确认诗画对照和画面']) expect(flow).toContain(part);
		expect(flow).not.toContain('歌');
		expect(target.querySelector('[data-video-status]').textContent).toContain('先选朗诵音频');
		expect(target.querySelector('[data-video-auto-note]').textContent).toContain('按诗的时代、情绪和意象');
		expect(target.querySelector('[data-video-music] input[type="file"]').getAttribute('accept')).toContain('.m4a');
		const m4a = new File([new Uint8Array([0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20])], '静夜思.m4a', { type: 'audio/x-m4a' });
		await dropOn(target.querySelector('[data-video-music]'), m4a);
		expect(toasts.error).not.toHaveBeenCalled();
		box.value = '静夜思 · 李白\n床前明月光，疑是地上霜。';
		box.dispatchEvent(new Event('input'));
		await sleep(10);
		expect(target.querySelector('[data-video-status]').textContent).toContain('诗词动画短片');
		expect(target.querySelector('[data-video-art-auto]').textContent).toContain('画风随诗');
		// away on an ordinary video and back: still a poem
		target.querySelector('[data-video-kind="normal"]').click();
		await sleep(10);
		expect(target.querySelector('[data-video-mv-contents]')).toBeFalsy();
		target.querySelector('[data-video-kind="mv"]').click();
		await sleep(10);
		expect(target.querySelector('[data-video-mv-content="poem"]').getAttribute('aria-checked')).toBe('true');
		target.querySelector('[data-video-workbench]').dispatchEvent(new Event('submit'));
		await sleep(20);
		expect(prepApi.startStudioPrep).not.toHaveBeenCalled();
		const entry = sent();
		expect(entry.files).toEqual([{ id: 'p9', name: '静夜思.m4a', type: 'file' }]);
		expect(entry.text).toContain('把这段诗词朗诵做成动画短片（MP4）');
		expect(entry.text).toContain('## 诗文\n静夜思 · 李白');
		expect(entry.text).toContain('原文件是 M4A，先用 ffmpeg 转一份 mp3 副本');
		expect(entry.text).toContain('按「诗词朗诵片」一节制作');
		expect(entry.text).not.toContain('把这首歌做成');
		expect(JSON.parse(localStorage.getItem('halo.videoStudio.settings')!)).toMatchObject({ kind: 'mv', mvContent: 'poem' });
	});

	it('deletes an uploaded MP3 and a finished task for good, after asking', async () => {
		api.getVideoPage.mockResolvedValue({ items: [], next: null });
		api.getMusicFiles.mockResolvedValue([
			{ id: 'old1', name: '旧歌.mp3', size: 1000, createdAt: 1 },
			{ id: 'mix2', name: '旧歌.mp3', size: 1000, createdAt: 2 }
		]);
		api.getVideoTasks.mockResolvedValue([
			videoTask({ chatId: 'ok1', id: 'ok1', state: 'done', now: '成片 1 个', endedAt: Math.floor(Date.now() / 1000), videos: [video(7)] }),
			videoTask({ chatId: 'run1', id: 'run1', state: 'running' })
		]);
		const target = await mount();
		await sleep(20);
		target.querySelector('[data-video-music-delete="old1"]').click();
		await sleep(10);
		expect(document.body.textContent).toContain('删除这首音乐');
		await confirmDelete();
		expect(api.deleteMusicFile).toHaveBeenCalledWith('token', 'old1');
		expect(target.querySelector('[data-video-music-pick="old1"]')).toBeFalsy();
		expect(target.querySelector('[data-video-music-pick="mix2"]')).toBeTruthy();
		// a task at work has 停止, not 删除
		expect(target.querySelector('[data-video-task="run1"] [data-video-task-delete]')).toBeFalsy();
		target.querySelector('[data-video-task-history-toggle]').click();
		await sleep(10);
		target.querySelector('[data-video-task="ok1"] [data-video-task-delete]').click();
		await sleep(10);
		expect(document.body.textContent).toContain('删除任务');
		api.deleteVideoTask.mockRejectedValueOnce({ detail: '已移除 6 字节；其余删除未完成，保留记录，可重试。' });
		await confirmDelete();
		expect(toasts.error).toHaveBeenCalledWith(expect.stringContaining('已移除 6 字节'));
		const retry = target.querySelector('[data-video-task="ok1"] [data-video-task-delete]');
		expect(retry).toBeTruthy();
		retry.click();
		await sleep(10);
		await confirmDelete();
		expect(api.deleteVideoTask).toHaveBeenCalledWith('token', 'ok1');
		expect(target.querySelector('[data-video-task="ok1"]')).toBeFalsy();
	});

	it('shows whether the home PC is on next to 生成位置, read when the page opens', async () => {
		api.getVideoPage.mockResolvedValue({ items: [], next: null });
		api.getPcStatus.mockResolvedValueOnce({ state: 'ready', checkedAt: Date.now() - 12_000 });
		let target = await mount();
		await sleep(20);
		let badge = target.querySelector('[data-pc-status]');
		expect(badge.getAttribute('data-pc-status')).toBe('ready');
		expect(badge.textContent).toContain('家里电脑在线');
		expect(badge.textContent).toMatch(/1[12] 秒前检测/);
		expect(api.getPcStatus).toHaveBeenCalledWith('token');
		apps.splice(0).forEach((app) => app.$destroy());
		document.body.innerHTML = '';
		// switched off: says so, and that the render moves to the server
		api.getPcStatus.mockResolvedValueOnce({ state: 'off', checkedAt: Date.now() - 5_000 });
		target = await mount();
		await sleep(20);
		badge = target.querySelector('[data-pc-status]');
		expect(badge.textContent).toContain('家里电脑已关机');
		expect(target.textContent).toContain('家里电脑现在不在线：会自动改在服务器渲染');
		apps.splice(0).forEach((app) => app.$destroy());
		document.body.innerHTML = '';
		// Windows SSH reachable, but WSL hung: surfaces clear status & server fallback note
		api.getPcStatus.mockResolvedValueOnce({ state: 'on-wsl-hung', checkedAt: Date.now() - 3_000 });
		target = await mount();
		await sleep(20);
		badge = target.querySelector('[data-pc-status]');
		expect(badge.getAttribute('data-pc-status')).toBe('on-wsl-hung');
		expect(badge.textContent).toContain('家里电脑WSL 无响应');
		expect(target.textContent).toContain('家里电脑已开机但 WSL 无响应');
		// Clicking the PC status badge refreshes live status without reloading the page
		api.getPcStatus.mockResolvedValueOnce({ state: 'ready', checkedAt: Date.now() });
		badge.click();
		await sleep(20);
		badge = target.querySelector('[data-pc-status]');
		expect(badge.getAttribute('data-pc-status')).toBe('ready');
		expect(badge.textContent).toContain('家里电脑在线');
	});

	it('a video left on the home PC is shown by its Windows path, ready to copy', async () => {
		api.getVideoPage.mockResolvedValue({ items: [], next: null });
		const path = 'D:\\HermesWork\\视频\\20261114-2021-笑一笑_歌词MV.mp4';
		api.getVideoTasks.mockResolvedValue([
			videoTask({ chatId: 'pc1', id: 'pc1', state: 'done', now: `成片在家里电脑：${path}`, endedAt: Math.floor(Date.now() / 1000), videos: [], pcVideos: [path] })
		]);
		const target = await mount();
		await sleep(20);
		target.querySelector('[data-video-task-history-toggle]').click();
		await sleep(10);
		const card = target.querySelector('[data-video-task="pc1"]');
		expect(card.querySelector('[data-video-task-player]')).toBeFalsy();
		const block = card.querySelector('[data-video-task-pc]');
		expect(block.textContent).toContain('成片在家里电脑');
		expect(block.querySelector('code').textContent).toBe(path);
		expect(card.querySelector('[data-step="video"]').textContent).toContain('成片在家里电脑');
		expect(card.querySelector('[data-step="video"]').getAttribute('data-state')).toBe('done');
		expect(block.querySelector(`[data-video-task-pc-copy]`)).toBeTruthy();
	});

	it('defaults to automatic rhythm and ignores the legacy control values', async () => {
		api.getVideoPage.mockResolvedValue({ items: [], next: null });
		// choices stored by the old page are dropped, not shown or sent
		localStorage.setItem(
			'halo.videoStudio.settings',
			JSON.stringify({ recipe: 'split-jizura', douyin: false, hook: 'pain', pace: 'balanced', jizuraAccent: true, voice: 'zh-CN-XiaoxiaoNeural' })
		);
		const target = await mount();
		for (const gone of [
			'[data-video-douyin-templates]',
			'[data-video-template]',
			'[data-video-idea-starters]',
			'[data-video-douyin-toggle]',
			'[data-video-hook]',
			'[data-video-pace]',
			'[data-video-recipe]',
			'[data-video-creative]',
			'[data-video-split-layout]',
			'[data-video-jizura-style]',
			'[data-video-jizura-accent]',
			'[data-video-mv-theme]',
			'[data-video-prep]',
			'[data-video-maker]'
		])
			expect([gone, !!target.querySelector(gone)]).toEqual([gone, false]);
		// what stays: frame, length, voice, subtitles, maker, place (the look is the maker's, from the script)
		expect(target.querySelectorAll('[data-video-frame]').length).toBe(3);
		expect(target.querySelectorAll('[data-video-voice]').length).toBe(4);
		expect(target.querySelector('[data-video-voice="female"]').className).toContain('is-on');
		expect(target.querySelector('[data-video-maker-select]').querySelectorAll('option').length).toBeGreaterThanOrEqual(8);
		expect(target.querySelectorAll('[data-video-place]').length).toBe(2);
		await typeIdea(target, '讲讲为什么越努力越内耗');
		const brief = () => target.querySelector('[data-video-brief] pre').textContent;
		expect(brief()).toContain('做法：自动');
		expect(brief()).toContain('节奏密度（自动，默认快节奏');
		expect(brief()).toContain('动画编排（智能导演）');
		expect(brief()).toContain('PC JIZURA 动效：默认不用');
		expect(brief()).toContain('配音：中文配音，女声');
		// 9:16 is packaged for Douyin by itself, other frames are not
		expect(target.querySelector('[data-video-auto-note]').textContent).toContain('竖屏自动按抖音爆款规格做');
		expect(brief()).toContain('## 抖音爆款规格');
		expect(target.querySelector('[data-video-launch]').textContent).toContain('抖音优化');
		target.querySelector('[data-video-frame="16:9"]').click();
		await sleep(10);
		expect(brief()).not.toContain('## 抖音爆款规格');
		expect(target.querySelector('[data-video-launch]').textContent).not.toContain('抖音优化');
	});

	it('submits a calm portrait from the workbench without adding fast hooks in enhancement or handoff', async () => {
		api.getVideoPage.mockResolvedValue({ items: [], next: null });
		const target = await mount();
		await typeIdea(target, '睡前听雨');
		expect(target.querySelectorAll('[data-video-rhythm]')).toHaveLength(3);
		target.querySelector('[data-video-rhythm="calm"]').click();
		await sleep(10);
		expect(target.querySelector('[data-video-rhythm="calm"]').getAttribute('aria-pressed')).toBe('true');
		expect(target.querySelector('[data-video-launch]').textContent).not.toContain('抖音优化');
		const preview = target.querySelector('[data-video-brief] pre').textContent;
		target.querySelector('[data-video-workbench]').dispatchEvent(new Event('submit'));
		await sleep(30);
		for (const text of [preview, prepApi.startStudioPrep.mock.calls[0][1].settings, sent().text]) {
			expect(text).toContain('9:16');
			expect(text).toContain('节奏密度：舒缓（已指定）');
			expect(text).not.toMatch(/抖音爆款|双钩子|1.5–3 秒|防划走/);
		}
		expect(JSON.parse(localStorage.getItem('halo.videoStudio.settings')).rhythm).toBe('calm');
	});

	it('offers the old boxed subtitles next to the default cinema style', async () => {
		api.getVideoPage.mockResolvedValue({ items: [], next: null });
		const target = await mount();
		await typeIdea(target, '雨夜面馆的一碗热面');
		const brief = () => target.querySelector('[data-video-brief] pre').textContent;
		const cinema = target.querySelector('[data-video-subtitle-style="cinema"]');
		expect(cinema.getAttribute('aria-pressed')).toBe('true');
		expect(brief()).not.toContain('subtitle_style');
		target.querySelector('[data-video-subtitle-style="box"]').click();
		await sleep(10);
		expect(target.querySelector('[data-video-subtitle-style="box"]').getAttribute('aria-pressed')).toBe('true');
		expect(brief()).toContain('subtitle_style: "box"');
		// no subtitles, no style row
		target.querySelector('[data-video-subtitles="off"]').click();
		await sleep(10);
		expect(target.querySelector('[data-video-subtitle-styles]')).toBeFalsy();
		expect(brief()).not.toContain('subtitle_style');
	});

	it('the chat\'s card leads back to the workbench and does not play the video again', async () => {
		const { writable } = await import('svelte/store');
		const { default: Card } = await import('./VideoTaskCard.svelte');
		const target = document.createElement('div');
		document.body.appendChild(target);
		apps.push(new Card({
			target,
			props: { task: videoTask({ state: 'done', videos: [video(3)], prep: 'done' }), where: 'chat' },
			context: new Map([['i18n', writable({ t: (s: string) => s })]])
		}));
		await sleep(10);
		expect(target.querySelector('[data-video-task-studio]').getAttribute('href')).toBe('/workspace/videos?task=chat-v1');
		expect(target.querySelector('[data-step="prep"]').getAttribute('data-state')).toBe('done');
		expect(target.querySelector('[data-video-task-player]')).toBeFalsy();
		expect(target.querySelector('[data-video-task-videos]').textContent).toContain('clip-3.mp4');
	});
});

describe('video drafts and timecoded feedback through the workbench', () => {
	const close = () => { apps.splice(0).forEach(app => app.$destroy()); document.body.innerHTML = ''; };
	it('accepts a selected studio original once, but never replaces an existing video draft without a choice', async () => {
		api.getVideoPage.mockResolvedValue({items:[], next:null});
		stores.user.set({id:'u1'});
		const send = () => sessionStorage.setItem('halo.handoff', JSON.stringify({
			to:'video', text:'', ownerId:'u1', from:{kind:'studio',id:'images',title:''},
			files:[{id:'B-file',name:'B.webp',type:'image'}], at:Date.now()
		}));
		let page = await mount();
		await typeIdea(page, '保留我的开场白');
		close();
		send();
		page = await mount();
		expect(page.querySelector('[data-video-idea]').value).toBe('保留我的开场白');
		expect(page.querySelector('[data-video-attachments] img')).toBeFalsy();
		const keep = Array.from(page.querySelectorAll('button')).find(b => b.textContent?.trim() === '保留当前草稿');
		keep!.click();
		close();
		page = await mount();
		expect(page.querySelector('[data-video-idea]').value).toBe('保留我的开场白');
		close();
		send();
		stores.user.set({id:'u2'});
		page = await mount();
		expect(page.querySelector('[data-video-attachments] img')).toBeFalsy();
		expect(sessionStorage.getItem('halo.handoff')).toBeNull();
		close();
		send();
		stores.user.set({id:'u1'});
		page = await mount();
		const replace = Array.from(page.querySelectorAll('button')).find(b => b.textContent?.trim() === '替换草稿');
		replace!.click();
		await sleep(15);
		expect(page.querySelector('[data-video-idea]').value).toBe('');
		expect(page.querySelector('[data-video-attachments] img').src).toContain('/files/B-file/content');
		expect(upload.uploadFileReliably).not.toHaveBeenCalled();
		expect(prepApi.startStudioPrep).not.toHaveBeenCalled();
		expect(api.startVideoTask).not.toHaveBeenCalled();
	});
	it('restores the original, enhancement, manual edits and file references for just their owner until submitted', async () => {
		api.getVideoPage.mockResolvedValue({ items: [], next: null });
		prepApi.startStudioPrep.mockResolvedValue(prepJob());
		sessionStorage.setItem('halo.handoff', JSON.stringify({ to: 'video', text: '原稿', files: [{id:'photo-a',name:'a.jpg',type:'image'}], at:Date.now() }));
		let page = await mount();
		page.querySelector('[data-video-enhance]').click();
		await sleep(20);
		await typeIdea(page, '手改最后一段，别加片尾');
		close();
		stores.user.set({id:'u2'});
		page = await mount();
		expect(page.querySelector('[data-video-idea]').value).toBe('');
		expect(page.querySelector('[data-video-attachments]')).toBeFalsy();
		close();
		stores.user.set({id:'u1'});
		page = await mount();
		expect(page.querySelector('[data-video-idea]').value).toBe('手改最后一段，别加片尾');
		expect(page.querySelector('[data-video-attachments] img').src).toContain('/files/photo-a/content');
		expect(JSON.parse(sessionStorage.getItem('halo.videoStudio.scriptDraft.v1::u1')!)).toMatchObject({
			idea:'手改最后一段，别加片尾', prepared:{original:'原稿',result:{idea:prepJob().result.idea}},
			files:[{id:'photo-a',kind:'image'}]
		});
		expect(upload.uploadFileReliably).not.toHaveBeenCalled();
		expect(prepApi.startStudioPrep).toHaveBeenCalledTimes(1);
		expect(api.startVideoTask).not.toHaveBeenCalled();
		api.startVideoTask.mockRejectedValueOnce(new Error('离线'));
		page.querySelector('[data-video-workbench]').dispatchEvent(new Event('submit'));
		await sleep(15);
		close();
		page = await mount();
		expect(page.querySelector('[data-video-idea]').value).toBe('手改最后一段，别加片尾');
		page.querySelector('[data-video-recover]').click();
		await sleep(20);
		expect(sent().files[0].id).toBe('photo-a');
		expect(sessionStorage.getItem('halo.videoStudio.scriptDraft.v1::u1')).toBeNull();
		expect(prepApi.startStudioPrep).toHaveBeenCalledTimes(1);
	});
	it('recovers a lost task response after remount with no second production or enhancement, retaining a newer draft', async () => {
		api.getVideoPage.mockResolvedValue({items:[], next:null});
		api.startVideoTask.mockRejectedValueOnce(new TypeError('network'));
		prepApi.startStudioPrep.mockResolvedValueOnce(prepJob({id:'a'.repeat(32)}));
		let page = await mount();
		await typeIdea(page, '原请求');
		page.querySelector('[data-video-workbench]').dispatchEvent(new Event('submit'));
		await sleep(15);
		const key = sent().client_key;
		expect(sent().brief).toContain('a'.repeat(32));
		expect(page.querySelector('[data-video-recovery]')).toBeTruthy();
		await typeIdea(page, '另一份待编辑的草稿');
		close();
		stores.user.set({id:'u2'});
		page = await mount();
		expect(page.querySelector('[data-video-recovery]')).toBeFalsy();
		expect(api.getVideoReceipt).not.toHaveBeenCalled();
		close();
		stores.user.set({id:'u1'});
		api.getVideoReceipt.mockResolvedValueOnce({status:'found',task:videoTask()});
		page = await mount();
		expect(api.getVideoReceipt).toHaveBeenCalledWith('token',key);
		expect(page.querySelector('[data-video-task="chat-v1"]')).toBeTruthy();
		expect(page.querySelector('[data-video-recovery]')).toBeFalsy();
		expect(page.querySelector('[data-video-idea]').value).toBe('另一份待编辑的草稿');
		expect(api.startVideoTask).toHaveBeenCalledTimes(1);
		expect(prepApi.startStudioPrep).toHaveBeenCalledTimes(1);
	});

	it('pending and failed lookups never re-submit; only a confirmed missing receipt resends the exact frozen form', async () => {
		api.getVideoPage.mockResolvedValue({items:[], next:null});
		api.startVideoTask.mockRejectedValueOnce({status:409,detail:'pending'});
		api.getVideoReceipt.mockResolvedValueOnce({status:'pending'}).mockRejectedValueOnce(new TypeError('offline')).mockResolvedValueOnce({status:'missing'});
		let page = await mount();
		await typeIdea(page, '原想法');
		page.querySelector('[data-video-workbench]').dispatchEvent(new Event('submit'));
		await sleep(15);
		const original = api.startVideoTask.mock.calls[0][1];
		close();
		page = await mount();
		expect(page.querySelector('[data-video-recovery]').textContent).toContain('服务端已接单');
		await typeIdea(page, '不应进入原任务的修改');
		page.querySelector('[data-video-recover]').click();
		await sleep(10);
		expect(page.querySelector('[data-video-recovery]').textContent).toContain('没有重新提交');
		expect(api.startVideoTask).toHaveBeenCalledTimes(1);
		page.querySelector('[data-video-recover]').click();
		await sleep(15);
		expect(api.startVideoTask.mock.calls[1][1]).toEqual(original);
		expect(prepApi.startStudioPrep).toHaveBeenCalledTimes(1);
		expect(page.querySelector('[data-video-idea]').value).toBe('不应进入原任务的修改');
	});

	it('never repeats an enhancement with a lost response: explicitly continue the original without it', async () => {
		api.getVideoPage.mockResolvedValue({items:[], next:null});
		prepApi.startStudioPrep.mockRejectedValueOnce(new TypeError('timeout'));
		let page = await mount();
		await typeIdea(page,'尚无增强回执');
		page.querySelector('[data-video-workbench]').dispatchEvent(new Event('submit'));
		await sleep(15);
		close();
		page = await mount();
		expect(page.querySelector('[data-video-recover]').textContent).toContain('用原文继续');
		expect(prepApi.startStudioPrep).toHaveBeenCalledTimes(1);
		expect(api.startVideoTask).not.toHaveBeenCalled();
		page.querySelector('[data-video-recover]').click();
		await sleep(20);
		expect(api.startVideoTask).toHaveBeenCalledTimes(1);
		expect(prepApi.startStudioPrep).toHaveBeenCalledTimes(1);
		expect(sent().brief).toContain('尚无增强回执');
		expect(sent().brief).not.toContain('正在增强需求，编号');
	});

	it('retains the acknowledged prep ID when its response arrives after the studio was unmounted', async () => {
		api.getVideoPage.mockResolvedValue({items:[],next:null});
		let ack!: (job: ReturnType<typeof prepJob>) => void;
		prepApi.startStudioPrep.mockImplementationOnce(() => new Promise(resolve => { ack = resolve; }));
		let page = await mount();
		await typeIdea(page, '离开时正在增强');
		page.querySelector('[data-video-workbench]').dispatchEvent(new Event('submit'));
		await sleep(10);
		close();
		ack(prepJob({id:'c'.repeat(32)}));
		await sleep(10);
		page = await mount();
		expect(api.startVideoTask).not.toHaveBeenCalled();
		page.querySelector('[data-video-recover]').click();
		await sleep(20);
		expect(sent().brief).toContain('c'.repeat(32));
		expect(prepApi.startStudioPrep).toHaveBeenCalledTimes(1);
	});
	it('requires a separate explicit decision to abandon an uncertain submission, without starting on confirmation', async () => {
		api.getVideoPage.mockResolvedValue({items:[], next:null});
		api.startVideoTask.mockRejectedValueOnce(new TypeError('network'));
		const page = await mount();
		await typeIdea(page,'先做第一版');
		page.querySelector('[data-video-workbench]').dispatchEvent(new Event('submit'));
		await sleep(15);
		const first = sent().client_key;
		page.querySelector('[data-video-another]').click();
		await sleep(5);
		expect(page.querySelector('[data-video-another]').textContent).toContain('确认放弃找回');
		page.querySelector('[data-video-another]').click();
		await sleep(5);
		expect(api.startVideoTask).toHaveBeenCalledTimes(1);
		expect(page.querySelector('[data-video-idea]').value).toBe('先做第一版');
		page.querySelector('[data-video-workbench]').dispatchEvent(new Event('submit'));
		await sleep(15);
		expect(sent().client_key).not.toBe(first);
	});
	it('resumes the same enhancement after refresh and keeps the job across a temporary network error', async () => {
		api.getVideoPage.mockResolvedValue({items:[], next:null});
		const key = 'halo.videoStudio.prepJob::u1';
		// Existing, already-created work; a refresh or bad connection must not buy another generation.
		sessionStorage.setItem(key, JSON.stringify({id:'j-pending',original:'原稿'}));
		prepApi.getStudioPrep.mockRejectedValueOnce({status:503}).mockResolvedValueOnce(prepJob({id:'j-pending'}));
		await mount();
		expect(JSON.parse(sessionStorage.getItem(key)!).id).toBe('j-pending');
		close();
		const page = await mount();
		expect(page.querySelector('[data-video-idea]').value).toBe(prepJob().result.idea);
		expect(prepApi.getStudioPrep).toHaveBeenCalledTimes(2);
		expect(prepApi.startStudioPrep).not.toHaveBeenCalled();
		expect(api.startVideoTask).not.toHaveBeenCalled();
		expect(sessionStorage.getItem(key)).toBeNull();
	});
	it('does not show an unscoped legacy job or its local text without server ownership', async () => {
		api.getVideoPage.mockResolvedValue({items:[], next:null});
		sessionStorage.setItem('halo.videoStudio.prepJob',JSON.stringify({id:'j-old',original:'OTHER-USER-SECRET'}));
		prepApi.getStudioPrep.mockRejectedValueOnce({status:404}).mockResolvedValueOnce(prepJob({id:'j-old',idea:'经服务端验证的原稿'}));
		let page = await mount();
		expect(page.querySelector('[data-video-idea]').value).toBe('');
		expect(page.textContent).not.toContain('OTHER-USER-SECRET');
		close();
		stores.user.set({id:'u2'});
		page = await mount();
		expect(page.querySelector('[data-video-idea]').value).toBe(prepJob().result.idea);
		expect(sessionStorage.getItem('halo.videoStudio.prepJob')).toBeNull();
		expect(JSON.parse(sessionStorage.getItem('halo.videoStudio.scriptDraft.v1::u2')!).prepared.original).toBe('经服务端验证的原稿');
		expect(prepApi.startStudioPrep).not.toHaveBeenCalled();
	});
	it('marks a moment without stopping the video, takes the words afterwards, seeks the right version, and only appends to its original chat draft', async () => {
		const rows = [video(1,{name:'final.mp4',chatId:'c-1'}),video(2,{name:'final.mp4'})];
		api.getVideoPage.mockResolvedValue({items: rows, next:null});
		const page = await mount();
		page.querySelector('[data-video-tab="library"]').click();
		await sleep(15);
		const open = async (n: number) => {
			page.querySelector(`[data-video-card="video_${n}"] button[aria-label^="播放"]`).click();
			await sleep(15);
		};
		const player = () => document.querySelector('[data-video-player]') as HTMLElement;
		const click = (selector:string) => (player().querySelector(selector) as HTMLElement).click();
		await open(1);
		const el = player().querySelector('video')!;
		Object.defineProperty(el,'currentTime',{value:12.7,writable:true});
		const pause = vi.fn();
		Object.defineProperty(el,'pause',{value:pause});
		click('[data-video-note-capture]');
		await sleep(5);
		el.currentTime = 13.2; // a second press for the same thing
		click('[data-video-note-capture]');
		await sleep(5);
		expect(pause).not.toHaveBeenCalled();
		expect(player().querySelectorAll('[data-video-note-why]')).toHaveLength(1);
		click('[data-video-note-edit]');
		await sleep(5);
		const box = player().querySelector('[data-video-note-editor]') as HTMLTextAreaElement;
		box.value = '转场太快'; box.dispatchEvent(new Event('input'));
		el.currentTime = 20;
		await sleep(5);
		click('[data-video-note-save]');
		await sleep(5);
		click('[data-video-note-jump]');
		expect(el.currentTime).toBe(12.7);
		localStorage.setItem('chat-input-c-1::u1',JSON.stringify({prompt:'已有草稿',files:[{id:'x'}]}));
		click('[data-video-note-chat]');
		await sleep(5);
		expect(nav.goto).toHaveBeenCalledWith('/c/c-1');
		const draft = JSON.parse(localStorage.getItem('chat-input-c-1::u1')!);
		expect(draft.files).toEqual([{id:'x'}]);
		expect(draft.prompt).toContain('已有草稿');
		expect(draft.prompt).toMatch(/final\.mp4.*0:12.*f1.*转场太快/);
		click('button[aria-label="关闭"]'); await sleep(10);
		await open(2);
		expect(player().textContent).not.toContain('转场太快');
		expect(player().textContent).toContain('没有关联对话');
		expect(player().querySelector('[data-video-note-chat]')).toBeFalsy();
		click('button[aria-label="关闭"]'); await sleep(10);
		await open(1);
		expect(player().textContent).toContain('转场太快');
		expect(api.startVideoTask).not.toHaveBeenCalled();
		expect(prepApi.startStudioPrep).not.toHaveBeenCalled();
		expect(api.redrawVideoCover).not.toHaveBeenCalled();
	});
});

describe('explicit source idea → draft → task → finished files', () => {
	const path = '知识库/视频选题/相同标题.md';
	it('selects only a video note, preserves the edited script on remount, and never sends the locator to the maker', async () => {
		const vault = await import('$lib/apis/vault');
		vi.mocked(vault.searchVaultNotes).mockResolvedValue({enabled:true, notes:[
			{path, title:'相同标题', folder:'知识库/视频选题', snippet:'私有笔记内容', updated_at:1},
			{path:'知识库/其他/相同标题.md', title:'相同标题', folder:'知识库/其他', snippet:'', updated_at:1}
		]});
		api.getVideoPage.mockResolvedValue({items:[], next:null});
		let page = await mount();
		expect(vault.searchVaultNotes).not.toHaveBeenCalled();
		page.querySelector('[data-video-idea-picker] button').click(); await sleep(15);
		expect(page.querySelectorAll('[data-video-idea-pick]').length).toBe(1);
		page.querySelector('[data-video-idea-pick]').click(); await sleep(10);
		expect(page.querySelector('[data-video-idea]').value).toBe('相同标题');
		await typeIdea(page, '我改过的剧本');
		apps.splice(0).forEach(app => app.$destroy()); document.body.innerHTML = '';
		page = await mount();
		expect(page.querySelector('[data-video-idea-selected]').textContent).toBe(path);
		expect(page.querySelector('[data-video-idea]').value).toBe('我改过的剧本');
		expect(vault.getVaultNote).not.toHaveBeenCalled();
		page.querySelector('[data-video-workbench]').dispatchEvent(new Event('submit')); await sleep(25);
		expect(sent().idea_note).toBe(path);
		expect(sent().text).not.toContain(path);
		expect(sent().text).not.toContain('私有笔记内容');
		expect(page.querySelector('[data-video-idea-selected]')).toBeFalsy();
	});
	it('offers a manual backlink only on completed filed videos, looks up original note on explicit click', async () => {
		const vault = await import('$lib/apis/vault');
		vi.mocked(vault.getVaultNote).mockResolvedValue({path,title:'原选题',content:'仅显式打开时查看',truncated:false,size:42,host_path:null});
		api.getVideoPage.mockResolvedValue({items:[],next:null});
		api.getVideoTasks.mockResolvedValue([
			videoTask({chatId:'fail',state:'failed',ideaNote:path,videos:[video(8)]}),
			videoTask({chatId:'done',state:'done',ideaNote:path,videos:[video(1),video(2)]})
		]);
		const page = await mount();
		page.querySelector('[data-video-task-history-toggle]').click(); await sleep(15);
		const good = page.querySelector('[data-video-task="done"] [data-video-idea-result]');
		expect(good.querySelector('[data-video-idea-copy]')).toBeTruthy();
		expect(page.querySelector('[data-video-task="fail"] [data-video-idea-copy]')).toBeFalsy();
		expect(vault.getVaultNote).not.toHaveBeenCalled();
		good.querySelector('button').click(); await sleep(15);
		expect(vault.getVaultNote).toHaveBeenCalledWith('token',path);
		expect(good.textContent).toContain('仅显式打开时查看');
	});
	it('the library looks up only the chosen file version and copies that version, not its sibling', async () => {
		const rows = [video(1,{chatId:'two'}),video(2,{chatId:'two'})];
		api.getVideoPage.mockResolvedValue({items:rows,next:null});
		api.getVideoTask.mockResolvedValue(videoTask({chatId:'two',state:'done',ideaNote:path,videos:rows}));
		const page = await mount();
		page.querySelector('[data-video-tab="library"]').click(); await sleep(20);
		page.querySelector('[data-video-card="video_2"] button[aria-label^="播放"]').click(); await sleep(15);
		const panel = document.querySelector('[data-video-player]')!;
		expect(api.getVideoTask).not.toHaveBeenCalled();
		(panel.querySelector('[data-video-library-idea]') as HTMLElement).click(); await sleep(15);
		expect(api.getVideoTask).toHaveBeenCalledWith('token','two');
		const clip = vi.fn().mockResolvedValue(undefined);
		const old = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
		Object.defineProperty(navigator, 'clipboard', {configurable:true,value:{writeText:clip}});
		try {
			(panel.querySelector('[data-video-idea-copy]') as HTMLElement).click(); await sleep(15);
			expect(clip.mock.calls[0][0]).toContain('/files/f2/content');
			expect(clip.mock.calls[0][0]).not.toContain('/files/f1/content');
		} finally {
			if (old) Object.defineProperty(navigator,'clipboard',old);
			else Reflect.deleteProperty(navigator,'clipboard');
		}
	});
});

describe('ordinary video script choice and task discovery', () => {
	const submit = (p: HTMLElement) => p.querySelector('[data-video-workbench]')!.dispatchEvent(new Event('submit'));
	it('lets an author keep both edited variants and render only the chosen original without a second enhancement', async () => {
		api.getVideoPage.mockResolvedValue({items:[],next:null});
		prepApi.startStudioPrep.mockResolvedValue(prepJob());
		const p = await mount();
		await typeIdea(p,'原稿：镜头 1 留白');
		p.querySelector<HTMLButtonElement>('[data-video-enhance]')!.click();
		await vi.waitFor(() => expect(p.querySelector('[data-video-script-compare]')).toBeTruthy());
		await typeIdea(p,'增强稿手改版');
		p.querySelector<HTMLButtonElement>('[data-video-mode-original]')!.click();
		await sleep(10);
		expect(p.querySelector<HTMLTextAreaElement>('[data-video-idea]')!.value).toBe('原稿：镜头 1 留白');
		await typeIdea(p,'原稿：静止 5 秒');
		p.querySelector<HTMLButtonElement>('[data-video-mode-flow]')!.click();
		await sleep(10);
		expect(p.querySelector<HTMLTextAreaElement>('[data-video-idea]')!.value).toBe('增强稿手改版');
		p.querySelector<HTMLButtonElement>('[data-video-mode-original]')!.click();
		await sleep(10);
		expect(p.querySelector('[data-video-script-compare]')?.textContent).toContain('增强稿手改版');
		submit(p); await vi.waitFor(() => expect(api.startVideoTask).toHaveBeenCalledTimes(1));
		expect(prepApi.startStudioPrep).toHaveBeenCalledTimes(1); // only the manual preview
		expect(sent().text).toContain('原稿：静止 5 秒');
		expect(sent().text).not.toContain('增强稿手改版');
		expect(sent().text).not.toContain('## 资料与依据');
	});
	it('requires confirmation of the exact original under user approval, including edits after preview', async () => {
		api.getVideoPage.mockResolvedValue({items:[],next:null});
		prepApi.getStudioFlow.mockResolvedValue({flow:{writer:'test',approval:'user'}});
		const p = await mount();
		await typeIdea(p,'原稿 A');
		p.querySelector<HTMLButtonElement>('[data-video-mode-original]')!.click();
		await sleep(10); submit(p); await sleep(10);
		expect(p.querySelector('[data-video-original-preview]')?.textContent).toContain('原稿 A');
		expect(api.startVideoTask).not.toHaveBeenCalled();
		await typeIdea(p,'原稿 B');
		expect(p.querySelector('[data-video-original-preview]')).toBeFalsy();
		submit(p); await sleep(10);
		expect(api.startVideoTask).not.toHaveBeenCalled();
		submit(p); await vi.waitFor(() => expect(api.startVideoTask).toHaveBeenCalledTimes(1));
		expect(prepApi.startStudioPrep).not.toHaveBeenCalled();
		expect(sent().text).toContain('原稿 B');
	});
	it('retries failed discovery, keeps an older live and failed card, and pages closed tasks independently', async () => {
		api.getVideoPage.mockResolvedValue({items:[],next:null});
		const ended = Array.from({length:9},(_,i)=>videoTask({chatId:'done-'+i,state:'done'}));
		const old = videoTask({chatId:'older-running'}), failed = videoTask({chatId:'older-failed',state:'failed'});
		api.getVideoTaskPage.mockRejectedValueOnce(new Error('offline')).mockImplementation(async (_token, cursor) =>
			cursor ? {items:[old,failed],next:null} : {items:ended,next:'after-head'});
		const p = await mount();
		await vi.waitFor(() => expect(p.querySelector('[data-video-task-read-error]')).toBeTruthy());
		p.querySelector<HTMLButtonElement>('[data-video-task-retry]')!.click();
		await vi.waitFor(() => expect(p.querySelector('[data-video-task="older-running"]')).toBeTruthy());
		expect(p.querySelector('[data-video-task="older-failed"]')).toBeTruthy();
		p.querySelector<HTMLButtonElement>('[data-video-task-history-toggle]')!.click(); await sleep(10);
		expect(p.querySelector('[data-video-task="done-8"]')).toBeFalsy();
		p.querySelector<HTMLButtonElement>('[data-video-task-more]')!.click(); await sleep(10);
		expect(p.querySelector('[data-video-task="done-8"]')).toBeTruthy();
		expect(api.startVideoTask).not.toHaveBeenCalled();
	});
});

it('the video library distinguishes an unread list from empty and retries just the read', async () => {
	api.getVideoPage.mockRejectedValueOnce(new Error('offline')).mockResolvedValue({items:[video(42)],next:null});
	const p=await mount();
	p.querySelector<HTMLButtonElement>('[data-video-tab="library"]')!.click(); await sleep(10);
	expect(p.querySelector('[data-video-library-error]')).toBeTruthy();
	expect(p.textContent).not.toContain('还没有视频');
	p.querySelector<HTMLButtonElement>('[data-video-library-retry]')!.click();
	await vi.waitFor(()=>expect(p.querySelector('[data-video-card="video_42"]')).toBeTruthy());
	expect(api.startVideoTask).not.toHaveBeenCalled();
});

describe('video studio read-only recovery and soundtrack picker', () => {
	it('keeps a cancelled enhancement pending after a lost reply, blocks duplicate starts and only POSTs again on explicit retry', async () => {
		(await import('$lib/utils/studio-cancel')).cancelRechecks.times = 0; // its own checks: studio-cancel.test.ts
		api.getVideoPage.mockResolvedValue({items: [], next: null});
		const job = prepJob({status:'running', result:null});
		prepApi.startStudioPrep.mockResolvedValue(job);
		prepApi.getStudioPrep.mockResolvedValue(job);
		prepApi.cancelStudioPrep.mockRejectedValueOnce(new Error('offline'));
		const page = await mount();
		await typeIdea(page, '保留原稿'); page.querySelector<HTMLButtonElement>('[data-video-enhance]')!.click(); await sleep(20);
		page.querySelector<HTMLButtonElement>('[data-studio-prep-cancel]')!.click(); await sleep(20);
		expect(page.querySelector('[data-studio-cancel-pending]')!.textContent).toContain('仍显示增强在运行');
		expect(page.querySelector<HTMLButtonElement>('[data-video-start]')!.disabled).toBe(true);
		page.querySelector('form')!.dispatchEvent(new Event('submit'));
		expect(api.startVideoTask).not.toHaveBeenCalled();
		prepApi.cancelStudioPrep.mockResolvedValueOnce({...job,status:'cancelled'});
		page.querySelector<HTMLButtonElement>('[data-studio-cancel-retry]')!.click(); await sleep(20);
		expect(page.querySelector('[data-studio-cancel-pending]')).toBeFalsy();
		expect(page.querySelector<HTMLTextAreaElement>('[data-video-idea]')!.value).toBe('保留原稿');
		expect(prepApi.startStudioPrep).toHaveBeenCalledTimes(1);
		expect(prepApi.cancelStudioPrep).toHaveBeenCalledTimes(2);
	});

	it('finds older tracks, retries a failed next page, and ignores a superseded search response', async () => {
		api.getVideoPage.mockResolvedValue({items: [], next: null});
		const tune=(id: string) => ({id,name:id+'.mp3',size:100,createdAt:100});
		api.getMusicFiles.mockResolvedValue(Array.from({length:6},(_,i)=>tune('recent'+i)));
		api.getMusicPage.mockResolvedValueOnce({items:[tune('first')],next:'stamp'})
			.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({items:[tune('older')],next:null});
		const page = await mount();
		expect(page.querySelectorAll('[data-video-music-pick]').length).toBe(6);
		page.querySelector<HTMLButtonElement>('[data-music-library-toggle]')!.click(); await sleep(20);
		page.querySelector<HTMLButtonElement>('[data-music-more]')!.click(); await sleep(20);
		expect(page.querySelector('[data-music-library-pick="first"]')).toBeTruthy();
		page.querySelector<HTMLButtonElement>('[data-music-retry]')!.click(); await sleep(20);
		expect(page.querySelector('[data-music-library-pick="older"]')).toBeTruthy();
		let ack!: (r: unknown) => void;
		api.getMusicPage.mockImplementationOnce(()=>new Promise(resolve=>{ack=resolve;}))
			.mockResolvedValueOnce({items:[tune('selected')],next:null});
		const input=page.querySelector<HTMLInputElement>('[data-music-search]')!;
		for (const term of ['old','new']) {
			input.value=term; input.dispatchEvent(new Event('input'));
			page.querySelector<HTMLButtonElement>('[data-music-search-submit]')!.click(); await sleep(10);
		}
		ack({items:[tune('stale')],next:null}); await sleep(15);
		expect(page.querySelector('[data-music-library-pick="stale"]')).toBeFalsy();
		page.querySelector<HTMLButtonElement>('[data-music-library-pick="selected"]')!.click(); await sleep(15);
		expect(page.querySelector('[data-video-music-picked]')!.getAttribute('data-video-music-picked')).toBe('selected');
		expect(upload.uploadFileReliably).not.toHaveBeenCalled();
	});
});

describe('画面小样 and answers from the task card (2026-12-17)', () => {
	const samples = {
		paths: ['D:\\HermesWork\\视频\\小样\\20261217-番茄\\01-角色.png'],
		images: [
			{ url: '/api/v1/files/s1/content', name: '02-开场' },
			{ url: '/api/v1/files/s2/content', name: '03-转场' }
		]
	};

	it('shows a poem\'s 诗画对照 above the samples as plain text, and plays a sample clip on demand', async () => {
		api.getVideoPage.mockResolvedValue({ items: [], next: null });
		const table = [
			'诗句｜意思｜画面｜动作',
			'床前明月光｜月光照在床前｜冷白月光铺满窗前地面｜窗纱随风轻摆',
			'疑是地上霜｜以为是一层霜｜地面泛霜色微光｜光斑缓缓移动',
			'举头望明月｜抬头看月亮｜仰视一轮明月｜云影掠过月面',
			'低头思故乡｜低头想起家乡｜远山与老屋叠影｜炊烟升起',
			'<img src=x onerror="window.__pwned=1">｜注入｜无｜无'
		].join('\n');
		const waiting = videoTask({
			maker: 'officlaude', state: 'replied', now: '画面小样做好了', waiting: 'sample', question: '小样可以吗？',
			samplePhase: 'sample', endedAt: Math.floor(Date.now() / 1000),
			samples: { paths: [], images: [{ url: '/api/v1/files/s1/content', name: '01-月夜' }],
				videos: [{ url: '/api/v1/files/c1/content', name: '03-动作' }], table }
		});
		api.getVideoTasks.mockResolvedValue([waiting]);
		const page = await mount();
		const card = page.querySelector('[data-video-task="chat-v1"]')!;
		const block = card.querySelector('[data-video-task-poem-table]') as HTMLDetailsElement;
		expect(block.open).toBe(true);
		expect(block.textContent).toContain('诗画对照 · 6 条');
		// the table comes before the pictures
		expect(block.compareDocumentPosition(card.querySelector('[data-video-task-samples]')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		const lines = () => Array.from(card.querySelectorAll('[data-video-task-poem-line]')).map((li) => li.textContent);
		expect(lines()).toHaveLength(4);
		expect(lines()[1]).toBe('床前明月光｜月光照在床前｜冷白月光铺满窗前地面｜窗纱随风轻摆');
		(card.querySelector('[data-video-task-poem-more]') as HTMLElement).click();
		await sleep(5);
		expect(lines()).toHaveLength(6);
		expect(lines()[5]).toContain('<img src=x');
		expect(block.querySelector('img')).toBeFalsy();
		expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined();
		const clip = card.querySelector('[data-video-task-sample-clip="/api/v1/files/c1/content"]') as HTMLVideoElement;
		expect(clip.getAttribute('preload')).toBe('none');
		expect(clip.hasAttribute('controls')).toBe(true);
		expect(card.textContent).toContain('03-动作');
		expect(card.textContent).not.toContain('小样在对话里');
	});

	it('a card without a table looks as before', async () => {
		api.getVideoPage.mockResolvedValue({ items: [], next: null });
		api.getVideoTasks.mockResolvedValue([videoTask({
			maker: 'officlaude', state: 'replied', now: '画面小样做好了', waiting: 'sample', samples,
			question: '这个方向可以吗？', samplePhase: 'sample', endedAt: Math.floor(Date.now() / 1000)
		})]);
		const page = await mount();
		const card = page.querySelector('[data-video-task="chat-v1"]')!;
		expect(card.querySelector('[data-video-task-poem-table]')).toBeFalsy();
		expect(card.querySelector('[data-video-task-sample-clips]')).toBeFalsy();
	});

	it('shows the samples, takes the go-ahead and follows the task to its next round', async () => {
		api.getVideoPage.mockResolvedValue({ items: [], next: null });
		const waiting = videoTask({
			maker: 'officlaude', state: 'replied', now: '画面小样做好了', waiting: 'sample', samples,
			question: '这个方向可以吗？', samplePhase: 'sample', endedAt: Math.floor(Date.now() / 1000)
		});
		api.getVideoTasks.mockResolvedValue([waiting]);
		api.replyVideoTask.mockReset().mockResolvedValue(
			videoTask({ maker: 'officlaude', state: 'background', now: 'officlaude 在后台制作', samplePhase: 'batch',
				runner: { runId: 'r2', agent: 'officlaude' }, messageId: 'm3', round: 1 })
		);
		const page = await mount();
		const card = page.querySelector('[data-video-task="chat-v1"]')!;
		expect(card.textContent).toContain('等你看小样');
		expect(card.querySelector('[data-video-task-sample-copy]')?.getAttribute('data-video-task-sample-copy')).toBe(samples.paths[0]);
		expect(card.textContent).toContain('在家里电脑上打开看');
		expect(card.querySelector('[data-video-task-sample="/api/v1/files/s1/content"] img')).toBeTruthy();
		expect(card.querySelector('[data-video-task-question]')!.textContent).toContain('这个方向可以吗');
		// 看小样 is a step of its own, the one at work
		expect(card.textContent).toContain('看小样');
		expect((card.querySelector('[data-video-task-revise]') as HTMLButtonElement).disabled).toBe(true);
		// 看大图 opens on the page's body (a chat message clips what is fixed inside it), steps through them
		(card.querySelector('[data-video-task-sample]') as HTMLElement).click();
		await sleep(5);
		const preview = () => document.querySelector('[data-image-preview]');
		expect(preview()?.parentElement).toBe(document.body);
		expect(preview()?.querySelector('img')?.getAttribute('src')).toBe('/api/v1/files/s1/content');
		expect(preview()?.querySelector('[data-image-preview-caption]')?.textContent?.trim()).toBe('02-开场');
		expect(preview()?.querySelector('[data-image-preview-nav="prev"]')).toBeFalsy();
		(preview()?.querySelector('[data-image-preview-nav="next"]') as HTMLElement).click();
		await sleep(5);
		expect(preview()?.querySelector('img')?.getAttribute('src')).toBe('/api/v1/files/s2/content');
		expect(preview()?.querySelector('[data-image-preview-caption]')?.textContent?.trim()).toBe('03-转场');
		expect(preview()?.querySelector('[data-image-preview-nav="next"]')).toBeFalsy();
		(preview()?.querySelector('[data-image-preview-bar] button[aria-label="Close"]') as HTMLElement).click();
		await sleep(5);
		expect(preview()).toBeFalsy();
		(card.querySelector('[data-video-task-approve]') as HTMLButtonElement).click();
		await vi.waitFor(() => expect(api.replyVideoTask).toHaveBeenCalledTimes(1));
		const [, chatId, form] = api.replyVideoTask.mock.calls[0];
		expect([chatId, form.action, form.text, form.expectedRef]).toEqual(['chat-v1', 'approve', '', 'm2']);
		await sleep(10);
		const after = page.querySelector('[data-video-task="chat-v1"]')!;
		expect(after.getAttribute('data-video-task-state')).toBe('background');
		expect(after.querySelector('[data-video-task-reply]')).toBeFalsy();
		expect(after.textContent).toContain('第 2 轮');
	});

	it('keeps what was written when an answer fails, and a finished task takes 再改一版', async () => {
		api.getVideoPage.mockResolvedValue({ items: [], next: null });
		api.getVideoTasks.mockResolvedValue([
			videoTask({ state: 'replied', waiting: 'question', question: '第二句是什么？', endedAt: Math.floor(Date.now() / 1000) }),
			videoTask({ chatId: 'done-1', id: 'done-1', state: 'done', pcVideos: ['D:\\HermesWork\\视频\\a.mp4'],
				endedAt: Math.floor(Date.now() / 1000) })
		]);
		api.replyVideoTask.mockReset().mockRejectedValueOnce({ status: 503, detail: 'Hermes 暂时不可用' });
		const page = await mount();
		const card = page.querySelector('[data-video-task="chat-v1"]')!;
		expect(card.textContent).toContain('等你回复');
		const box = card.querySelector('[data-video-task-reply-text]') as HTMLTextAreaElement;
		box.value = '是晚风';
		box.dispatchEvent(new Event('input'));
		await sleep(5);
		(card.querySelector('[data-video-task-answer]') as HTMLButtonElement).click();
		await vi.waitFor(() => expect(card.querySelector('[data-video-task-reply-error]')?.textContent).toContain('Hermes 暂时不可用'));
		expect((card.querySelector('[data-video-task-reply-text]') as HTMLTextAreaElement).value).toBe('是晚风');
		expect(api.replyVideoTask.mock.calls[0][2]).toMatchObject({ action: 'answer', text: '是晚风' });
		// the finished one, among the ended tasks
		page.querySelector<HTMLButtonElement>('[data-video-task-history-toggle]')!.click();
		await sleep(10);
		const done = page.querySelector('[data-video-task="done-1"]')!;
		(done.querySelector('[data-video-task-revise-open]') as HTMLButtonElement).click();
		await sleep(5);
		const field = done.querySelector('[data-video-task-reply-text]') as HTMLTextAreaElement;
		field.value = '结尾慢一点';
		field.dispatchEvent(new Event('input'));
		await sleep(5);
		api.replyVideoTask.mockResolvedValueOnce(videoTask({ chatId: 'done-1', id: 'done-1', state: 'running', round: 1 }));
		(done.querySelector('[data-video-task-again-send]') as HTMLButtonElement).click();
		await vi.waitFor(() => expect(api.replyVideoTask).toHaveBeenCalledTimes(2));
		expect(api.replyVideoTask.mock.calls[1][2]).toMatchObject({ action: 'again', text: '结尾慢一点', expectedRef: 'm2' });
	});

	it('a failed task offers 继续 in the main list; a stopped one handed over leaves 已结束 and is followed again', async () => {
		api.getVideoPage.mockResolvedValue({ items: [], next: null });
		const targets = [{ key: 'codex', label: 'codex' }];
		const failed = videoTask({ chatId: 'f1', id: 'f1', maker: 'officlaude', state: 'failed', endedIn: 'runner', now: 'officlaude 出错退出',
			endedAt: Math.floor(Date.now() / 1000), takeover: { reason: 'failed', resume: true, targets } });
		const stopped = videoTask({ chatId: 's1', id: 's1', maker: 'officlaude', state: 'stopped', endedIn: 'runner', now: '已停止',
			endedAt: Math.floor(Date.now() / 1000), takeover: { reason: 'stopped', resume: false, targets } });
		api.getVideoTasks.mockResolvedValue([failed, stopped]);
		const page = await mount();
		const main = page.querySelector('[data-video-task="f1"]')!;
		expect(main.querySelector('[data-video-task-resume]')).toBeTruthy();
		expect(page.querySelector('[data-video-task="s1"]')).toBeFalsy();
		page.querySelector<HTMLButtonElement>('[data-video-task-history-toggle]')!.click();
		await sleep(10);
		const card = page.querySelector('[data-video-task="s1"]')!;
		expect(card.querySelector('[data-video-task-resume]')).toBeFalsy();
		(card.querySelector('[data-video-task-handoff="codex"]') as HTMLButtonElement).click();
		await sleep(5);
		const taken = videoTask({ chatId: 's1', id: 's1', maker: 'codex', state: 'background', now: 'codex 接手制作', messageId: 'm3',
			tookOverFrom: 'officlaude', runner: { runId: 'r9', agent: 'codex' } });
		api.replyVideoTask.mockReset().mockResolvedValue(taken);
		vi.useFakeTimers();
		try {
			(card.querySelector('[data-video-task-handoff-send]') as HTMLButtonElement).click();
			await vi.advanceTimersByTimeAsync(20);
			expect(api.replyVideoTask.mock.calls[0][2]).toMatchObject({ action: 'handoff', target: 'codex', text: '', expectedRef: 'm2' });
			// 已结束 is empty now (its toggle goes with it)
			expect(page.querySelector('[data-video-task-history-toggle]')?.textContent ?? '').not.toContain('（1）');
			// back in the main list, at work again: the list is read again until it ends
			api.getVideoTasks.mockResolvedValue([failed, taken]);
			const reads = api.getVideoTaskPage.mock.calls.length;
			await vi.advanceTimersByTimeAsync(10001);
			expect(api.getVideoTaskPage.mock.calls.length).toBeGreaterThan(reads);
			const back = page.querySelector('[data-video-task="s1"]')!;
			expect(back.getAttribute('data-video-task-state')).toBe('background');
			expect(back.querySelector('[data-video-task-facts]')!.textContent).toContain('接手自 officlaude');
			expect(back.querySelector('[data-video-task-takeover]')).toBeFalsy();
		} finally { vi.useRealTimers(); }
	});

	it('the 小样 setting is on by default, in the brief, and off leaves it out', async () => {
		api.getVideoPage.mockResolvedValue({ items: [], next: null });
		prepApi.startStudioPrep.mockRejectedValue({ status: 422, detail: '没有可用来增强的文本模型' });
		const target = await mount();
		expect(target.querySelector('[data-video-sample="on"]').getAttribute('aria-pressed')).toBe('true');
		expect(target.textContent).toContain('看小样');
		expect(target.textContent).toContain('留在家里电脑');
		await typeIdea(target, '做个片头');
		target.querySelector('[data-video-workbench]').dispatchEvent(new Event('submit'));
		await sleep(30);
		expect(sent().text).toContain('- 画面小样：先给我看');
		target.querySelector('[data-video-sample="off"]').click();
		await sleep(5);
		expect(target.querySelector('[data-video-sample="off"]').getAttribute('aria-pressed')).toBe('true');
	});
});

describe('找茬审片 in the player', () => {
	const reviewed = (extra: Record<string, unknown> = {}) =>
		videoTask({
			state: 'done',
			endedAt: Math.floor(Date.now() / 1000) - 60,
			videos: [video(7)],
			runner: { runId: 'r', agent: 'codex' },
			review: { findings: [{ at: 3, end: 4, sure: true, text: '画面静止：结尾', version: '' }], checked: '已查', fileIds: ['f7'] },
			...extra
		});
	const player = () => document.querySelector('[data-video-player]') as HTMLElement;
	const words = (page: Element) => page.textContent!.replace(/\s+/g, ' ');
	const button = (root: Element, label: string) =>
		(Array.from(root.querySelectorAll('[data-halo-hunt-gate] button')) as HTMLElement[]).find((b) => b.textContent!.includes(label))!;
	const finished = async () => {
		const page = await mount();
		if (!page.querySelector('[data-video-task="chat-v1"]')) page.querySelector('[data-video-task-history-toggle]').click();
		await sleep(10);
		return page;
	};
	beforeEach(() => api.getVideoPage.mockResolvedValue({ items: [], next: null }));

	it('opens from the card with the findings still covered, and 直接看 shows them as before', async () => {
		api.getVideoTasks.mockResolvedValue([reviewed()]);
		const page = await finished();
		const card = page.querySelector('[data-video-task="chat-v1"]');
		await vi.waitFor(() => expect(card.querySelector('[data-halo-hunt-gate]')).toBeTruthy());
		expect(words(page)).not.toContain('画面静止：结尾');
		button(card, '找茬').click();
		await vi.waitFor(() => expect(player()?.querySelector('[data-halo-hunt-press]')).toBeTruthy());
		expect(player().getAttribute('data-hunting')).toBe('true');
		// its answer and the notes stay out of the way while one looks
		expect(player().querySelector('[data-video-notes]')).toBeFalsy();
		expect(words(player())).not.toContain('画面静止：结尾');
		(player().querySelector('button[aria-label="关闭"]') as HTMLElement).click();
		await sleep(10);
		expect(player()).toBeFalsy();
		button(card, '直接看').click();
		await vi.waitFor(() => expect(words(card)).toContain('画面静止：结尾'));
	});
	it('with 游戏点缀 off shows the findings at once and nothing of the play', async () => {
		stores.settings.set({ playLayer: false });
		try {
			api.getVideoTasks.mockResolvedValue([reviewed()]);
			const page = await finished();
			expect(words(page)).toContain('画面静止：结尾');
			expect(page.querySelector('[data-halo-hunt-gate]')).toBeFalsy();
		} finally {
			stores.settings.set({});
		}
	});
});
