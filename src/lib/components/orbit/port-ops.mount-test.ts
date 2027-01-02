/* eslint-disable @typescript-eslint/no-explicit-any -- domino DOM is untyped */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';
import { takeHandoff } from '$lib/utils/handoff';

installDominoDom('http://localhost/teams');

const now = Date.now() / 1000;
const baseSave = () => ({
	n: { 'coin.in': 600 } as Record<string, number>,
	lo: {},
	own: [] as string[],
	day: {} as Record<string, Record<string, number>>,
	pref: { mute: true } as Record<string, unknown>,
	doc: {} as Record<string, { v: string; at: number }>,
	at: 1
});

const hermesApi = vi.hoisted(() => ({
	getOrbitState: vi.fn(),
	saveOrbitState: vi.fn(),
	getRunnerVoyages: vi.fn(),
	listHermesJobs: vi.fn(),
	hermesJobAction: vi.fn(),
	getHermesJobOutputs: vi.fn(),
	getHermesJobExecutions: vi.fn(),
	stopHermesBackgroundRunner: vi.fn(),
	getTaskInbox: vi.fn(),
	getOrbitToday: vi.fn(),
	getOrbitTotals: vi.fn(),
	getOrbitCrew: vi.fn(),
	getOrbitCity: vi.fn(),
	gatewayVersions: vi.fn(),
	getOfficialQuotas: vi.fn(),
	probeHermesRoutingModel: vi.fn(),
	markHermesChatRead: vi.fn(),
	actOnTaskInboxItem: vi.fn()
}));
const notesApi = vi.hoisted(() => ({
	createNewNote: vi.fn(),
	getNotes: vi.fn(async () => []),
	searchNotes: vi.fn(async () => ({ items: [], total: 0 }))
}));
const linksApi = vi.hoisted(() => ({
	startLinkDigest: vi.fn()
}));
const knowledgeApi = vi.hoisted(() => ({
	getKnowledgeBaseList: vi.fn(async () => [])
}));
const retrievalApi = vi.hoisted(() => ({
	queryCollection: vi.fn(async () => ({ documents: [[]], metadatas: [[]] }))
}));
const autoApi = vi.hoisted(() => ({
	correctAutoRoute: vi.fn()
}));
const memApi = vi.hoisted(() => ({
	addNewMemory: vi.fn(),
	deleteMemoryById: vi.fn(),
	setMemoryPinned: vi.fn(),
	getMemories: vi.fn(async () => [])
}));
const promptsApi = vi.hoisted(() => ({
	createNewPrompt: vi.fn(),
	getPromptList: vi.fn(),
	deletePromptById: vi.fn()
}));
const promptsUseApi = vi.hoisted(() => ({
	getSaid: vi.fn(async () => []),
	markPromptUsed: vi.fn()
}));
const studioApi = vi.hoisted(() => ({
	ALBUM_NAMES: {
		info: '信息图',
		sword: '仙侠剑客',
		pets: '猫与萌宠',
		people: '人物肖像',
		land: '山河风景',
		mecha: '科幻机甲',
		food: '美食小馆',
		art: '奇想画室'
	},
	getImageStudioItemPage: vi.fn(async () => ({ items: [], next: null })),
	setGalleryFavorite: vi.fn(async () => true),
	setGalleryAlbum: vi.fn(async () => true),
	getGalleryAlbums: vi.fn(async () => ({ albums: [], unsorted: 0 })),
	getKeptCompares: vi.fn(async () => ({ rows: [] }))
}));
const userSettings = vi.hoisted(() => ({
	saveUserSettingsPatch: vi.fn(async () => ({}))
}));
const dayDoneApi = vi.hoisted(() => ({
	doneThings: vi.fn(),
	doneText: vi.fn((things: Array<{ title: string }>) => `## 今天做过的事\n\n${things.map((t) => `- ${t.title}`).join('\n')}`),
	leaveForJournal: vi.fn(() => true),
	startOfDay: vi.fn(() => 0),
	startOfWeek: vi.fn(() => 0)
}));
const nav = vi.hoisted(() => ({ goto: vi.fn() }));
const launchMod = vi.hoisted(() => ({ launch: vi.fn() }));
const toastMod = vi.hoisted(() => ({
	toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }
}));

vi.mock('$lib/apis/hermes', () => hermesApi);
vi.mock('$lib/apis/notes', () => notesApi);
vi.mock('$lib/apis/links', () => linksApi);
vi.mock('$lib/apis/knowledge', () => knowledgeApi);
vi.mock('$lib/apis/retrieval', () => retrievalApi);
vi.mock('$lib/apis/auto', () => autoApi);
vi.mock('$lib/apis/memories', () => memApi);
vi.mock('$lib/apis/prompts', () => promptsApi);
vi.mock('$lib/apis/prompts/use', () => promptsUseApi);
vi.mock('$lib/apis/image-studio', () => studioApi);
vi.mock('$lib/utils/user-settings', () => userSettings);
vi.mock('$lib/utils/day-done', () => dayDoneApi);
vi.mock('$app/navigation', () => nav);
vi.mock('svelte-sonner', () => toastMod);
vi.mock('$lib/utils', async (original) => ({
	...((await original()) as object),
	copyToClipboard: vi.fn(async () => true)
}));
vi.mock('$lib/utils/clipboard', () => ({
	copyToClipboard: vi.fn(async () => true)
}));
vi.mock('./launch', () => launchMod);

const sleep = (ms = 25) => new Promise((r) => setTimeout(r, ms));
async function waitFor(check: () => unknown, timeoutMs = 4000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (check()) return;
		await sleep(20);
	}
}

let app: any;
let realCreate: ((name: string) => HTMLElement) | undefined;
const q = <T extends Element = HTMLElement>(sel: string) => document.querySelector(sel) as unknown as T;

beforeEach(async () => {
	const g = globalThis as any;
	g.localStorage.clear?.();
	g.sessionStorage.clear?.();
	g.localStorage.token = 'tok';
	g.requestAnimationFrame = (run: (t: number) => void) => setTimeout(() => run(performance.now()), 16);
	g.cancelAnimationFrame = clearTimeout;
	realCreate ??= document.createElement.bind(document);
	(document as any).createElement = (name: string) => {
		const el = realCreate!(name) as any;
		const put = (key: string, value: unknown) =>
			Object.defineProperty(el, key, { configurable: true, writable: true, value });
		put('clientWidth', 760);
		put('clientHeight', 620);
		put('getBoundingClientRect', () => ({ left: 0, top: 0, width: 760, height: 620 }));
		if (name === 'canvas') put('getContext', () => null);
		if (name === 'dialog') {
			put('showModal', () => {});
			put('close', () => {
				put('close', () => {});
				el.dispatchEvent(new Event('close'));
			});
		}
		return el;
	};
	g.Image = class {
		width = 64;
		height = 64;
		onload?: () => void;
		set src(_: string) {
			setTimeout(() => this.onload?.(), 0);
		}
	};

	hermesApi.getOrbitState.mockReset().mockResolvedValue(baseSave());
	hermesApi.saveOrbitState.mockReset().mockImplementation(async (_t: string, s: unknown) => s);
	hermesApi.getRunnerVoyages.mockReset().mockResolvedValue({ live: true, running: [], voyages: [] });
	hermesApi.listHermesJobs.mockReset().mockResolvedValue([]);
	hermesApi.hermesJobAction.mockReset().mockResolvedValue({ ok: true });
	hermesApi.getHermesJobOutputs.mockReset().mockResolvedValue([{ timestamp: now, content: '巡检全部正常' }]);
	hermesApi.getHermesJobExecutions.mockReset().mockResolvedValue([]);
	hermesApi.stopHermesBackgroundRunner.mockReset().mockResolvedValue({ report_shown: true, resumable: true });
	hermesApi.getTaskInbox.mockReset().mockResolvedValue({ attention: [], running: [], ended: [] });
	hermesApi.getOrbitToday.mockReset().mockResolvedValue({});
	hermesApi.getOrbitTotals.mockReset().mockResolvedValue({ models: {} });
	hermesApi.getOrbitCrew.mockReset().mockResolvedValue({
		halo: { today: {}, week: {}, month: {}, rooms: {} },
		calls: { today: {}, week: {}, month: {}, latest: {}, hours: {}, running: [], feed: [], faults: [], served: ['gpt-chat', 'claude-chat'], days: [] }
	});
	hermesApi.getOrbitCity.mockReset().mockResolvedValue({});
	hermesApi.getOfficialQuotas.mockReset().mockResolvedValue({ quotas: [], fetched_at: now });
	hermesApi.probeHermesRoutingModel.mockReset().mockResolvedValue({
		model: 'gpt-5',
		ok: true,
		latency_ms: 420,
		reply: 'pong',
		error: null
	});
	hermesApi.markHermesChatRead.mockReset().mockResolvedValue({ ok: true });
	hermesApi.actOnTaskInboxItem.mockReset().mockResolvedValue({ ok: true });
	notesApi.createNewNote.mockReset().mockResolvedValue({ id: 'n-101', title: '星港笔记' });
	notesApi.getNotes.mockReset().mockResolvedValue([]);
	notesApi.searchNotes.mockReset().mockResolvedValue({ items: [], total: 0 });
	linksApi.startLinkDigest.mockReset().mockResolvedValue({
		id: 'ld-1',
		url: 'https://example.com/post',
		title: '示例文章',
		status: 'running',
		step: 'fetch'
	});
	knowledgeApi.getKnowledgeBaseList.mockReset().mockResolvedValue([]);
	retrievalApi.queryCollection.mockReset().mockResolvedValue({ documents: [[]], metadatas: [[]] });
	memApi.addNewMemory.mockReset().mockResolvedValue({ id: 'm-202', content: '优先写单测' });
	memApi.getMemories.mockReset().mockResolvedValue([]);
	memApi.deleteMemoryById.mockReset().mockResolvedValue(true);
	memApi.setMemoryPinned.mockReset().mockResolvedValue(true);
	promptsApi.createNewPrompt.mockReset().mockResolvedValue({ id: 'p-303' });
	promptsApi.getPromptList.mockReset().mockResolvedValue({
		items: [{ id: 'p1', name: '代码体检', command: '/review', content: '请检查这段代码的边界条件' }],
		total: 1
	});
	studioApi.setGalleryAlbum.mockReset().mockResolvedValue(true);
	userSettings.saveUserSettingsPatch.mockReset().mockResolvedValue({});
	nav.goto.mockReset();
	launchMod.launch.mockReset();
	toastMod.toast.success.mockReset();
	toastMod.toast.error.mockReset();

	const stores = await import('$lib/stores');
	stores.user.set({ id: 'u-ops', role: 'admin' } as any);
	stores.config.set({ hermes_agent_model_ids: ['hermes-agent'] } as any);
	stores.models.set([
		{ id: 'hermes-agent', name: 'Hermes' },
		{ id: 'gpt-5', name: 'GPT-5' },
		{ id: 'claude-sonnet', name: 'Claude Sonnet' }
	] as any);
	stores.settings.set({ models: ['claude-sonnet'] } as any);
	stores.hermesBackgroundRuns.set([]);
	stores.hermesActiveRuns.set([]);
	stores.workActivity.set([]);

	const saveMod = await import('./save');
	saveMod.save.set(baseSave());
});

afterEach(() => {
	app?.$destroy();
	app = null;
	document.body.innerHTML = '';
});

describe('星港真功能操控与反向直达 mount tests', () => {
	it('PortOpsSheet saves notes & pinned memories in place (with undo) and preserves input on failure', async () => {
		const onClose = vi.fn();
		const onOpen = vi.fn();
		const { default: PortOpsSheet } = await import('./PortOpsSheet.svelte');
		app = new PortOpsSheet({ target: document.body, props: { onClose, onOpen } });
		await waitFor(() => q('[data-halo-ops-prompt="p1"]'));

		// 1. Prompt chip fills input and dispatches runner command without auto-sending
		q<HTMLButtonElement>('[data-halo-ops-prompt="p1"]').click();
		await sleep();
		q<HTMLButtonElement>('[data-halo-ops-target="runner"]').click();
		await sleep();
		q<HTMLButtonElement>('[data-halo-ops-runner="codex"]').click();
		await sleep();
		q<HTMLButtonElement>('[data-halo-ops-send]').click();
		await sleep();
		expect(onClose).toHaveBeenCalledTimes(1);
		expect(onOpen).toHaveBeenCalledWith('/?models=hermes-agent');
		const handed = takeHandoff(sessionStorage, 'chat', { ownerId: 'u-ops' });
		expect(handed?.text).toBe('/codex 请检查这段代码的边界条件');
		expect(handed?.send).toBe(false);

		// 2. Quick note failure keeps input, retry succeeds in place
		q<HTMLButtonElement>('[data-halo-ops-tab="note"]').click();
		await sleep();
		const body = q<HTMLTextAreaElement>('[data-halo-ops-note-body]');
		body.value = '记下今天要修的重点';
		body.dispatchEvent(new Event('input'));
		await sleep();

		notesApi.createNewNote.mockRejectedValueOnce(new Error('网络抖动'));
		q<HTMLButtonElement>('[data-halo-ops-note-save]').click();
		await waitFor(() => q('.bad'));
		expect(q('.bad')?.textContent).toContain('网络抖动');
		expect(q<HTMLTextAreaElement>('[data-halo-ops-note-body]').value).toBe('记下今天要修的重点');

		notesApi.createNewNote.mockResolvedValueOnce({ id: 'n-88', title: '2027-01-02 星港随手记' });
		q<HTMLButtonElement>('[data-halo-ops-note-save]').click();
		await waitFor(() => q('[data-halo-ops-note-saved="n-88"]'));
		expect(notesApi.createNewNote).toHaveBeenCalledTimes(2);

		// 3. Quick memory saves, pins, and undoes via deleteMemoryById
		q<HTMLButtonElement>('[data-halo-ops-tab="memory"]').click();
		await sleep();
		const memInput = q<HTMLTextAreaElement>('[data-halo-ops-mem-input]');
		memInput.value = '回答尽量先给结论';
		memInput.dispatchEvent(new Event('input'));
		const pinBox = q<HTMLInputElement>('[data-halo-ops-mem-pin]');
		pinBox.checked = true;
		pinBox.dispatchEvent(new Event('change'));
		await sleep();

		q<HTMLButtonElement>('[data-halo-ops-mem-save]').click();
		await waitFor(() => q('[data-halo-ops-mem-undo]'));
		expect(memApi.addNewMemory).toHaveBeenCalledWith('tok', '回答尽量先给结论');
		expect(memApi.setMemoryPinned).toHaveBeenCalledWith('tok', 'm-202', true);

		q<HTMLButtonElement>('[data-halo-ops-mem-undo]').click();
		await waitFor(() => q('[data-halo-ops-mem-saved]')?.textContent?.includes('已撤回'));
		expect(memApi.deleteMemoryById).toHaveBeenCalledWith('tok', 'm-202');
	});

	it('Cargo allows running (with confirm), pausing/undoing, resuming, and reading outputs of non-failed real jobs', async () => {
		const healthyJob = {
			id: 'job-daily',
			name: '每日系统巡检',
			prompt: 'check',
			schedule_display: '每天 08:00',
			repeat: { interval_hours: 24 },
			deliver: 'origin',
			enabled: true,
			state: 'scheduled',
			created_at: now - 86400 * 5,
			last_run_at: now - 3600,
			next_run_at: now + 3600,
			last_status: 'ok'
		};
		hermesApi.listHermesJobs.mockResolvedValue([healthyJob]);
		const { default: Cargo } = await import('./Cargo.svelte');
		app = new Cargo({
			target: document.body,
			props: { fleet: { tasks: [1, 1, 1], total: 3, today: [0, 0, 0], rank: 0, alloy: 9 }, leaveFor: vi.fn() }
		});
		await waitFor(() => q('[data-halo-cargo-job-ops="job-daily"]'));

		// Run requires confirmation first
		q<HTMLButtonElement>('[data-halo-cargo-run="job-daily"]').click();
		await sleep();
		expect(hermesApi.hermesJobAction).not.toHaveBeenCalled();
		expect(q('[data-halo-cargo-run="job-daily"]')?.textContent).toContain('确定立即发船');
		// Second press runs the job; wait for load() reload to finish so jobBusy resets
		q<HTMLButtonElement>('[data-halo-cargo-run="job-daily"]').click();
		await waitFor(() => hermesApi.listHermesJobs.mock.calls.length >= 2);
		await sleep();
		expect(hermesApi.hermesJobAction).toHaveBeenCalledWith('tok', 'job-daily', 'run');

		// Pause and undo
		q<HTMLButtonElement>('[data-halo-cargo-pause="job-daily"]').click();
		await waitFor(() => q('[data-halo-cargo-undo]') && hermesApi.listHermesJobs.mock.calls.length >= 3);
		await sleep();
		expect(hermesApi.hermesJobAction).toHaveBeenCalledWith('tok', 'job-daily', 'pause');
		q<HTMLButtonElement>('[data-halo-cargo-undo]').click();
		await waitFor(() => hermesApi.hermesJobAction.mock.calls.length === 3);
		expect(hermesApi.hermesJobAction).toHaveBeenLastCalledWith('tok', 'job-daily', 'resume');

		// Read latest output inline without leaving 星港
		q<HTMLButtonElement>('[data-halo-cargo-output="job-daily"]').click();
		await waitFor(() => q('[data-halo-cargo-output-box="job-daily"]')?.textContent?.includes('巡检全部正常'));
		expect(hermesApi.getHermesJobOutputs).toHaveBeenCalledWith('tok', 'job-daily', 1);
	});

	it('TaskStrip stops a running background runner in place with two-step confirmation', async () => {
		const stores = await import('$lib/stores');
		stores.hermesBackgroundRuns.set([
			{
				run_id: 'r-stop-1',
				agent: 'officlaude',
				chat_id: 'c-1',
				started_at: now - 120,
				updated_at: now - 10,
				step: 4,
				last_activity: '正在跑单测'
			} as any
		]);
		const { default: TaskStrip } = await import('./TaskStrip.svelte');
		app = new TaskStrip({
			target: document.body,
			props: { onOpen: vi.fn(), quiet: true, currentPlace: 'fishing' }
		});
		await waitFor(() => q('[data-halo-port-mini-toggle]'));
		q<HTMLButtonElement>('[data-halo-port-mini-toggle]').click();
		await waitFor(() => q('[data-halo-port-mini-stop="r-stop-1"]'));

		// First press arms, does not stop yet
		q<HTMLButtonElement>('[data-halo-port-mini-stop="r-stop-1"]').click();
		await sleep();
		expect(hermesApi.stopHermesBackgroundRunner).not.toHaveBeenCalled();
		expect(q('[data-halo-port-mini-stop="r-stop-1"]')?.textContent).toContain('确认停止');

		// Second press stops in place
		q<HTMLButtonElement>('[data-halo-port-mini-stop="r-stop-1"]').click();
		await waitFor(() => hermesApi.stopHermesBackgroundRunner.mock.calls.length === 1);
		expect(hermesApi.stopHermesBackgroundRunner).toHaveBeenCalledWith('tok', 'r-stop-1');
	});

	it('Crew partner sheet switches default chat model with undo and opens chat / dispatches runner tasks', async () => {
		hermesApi.getOrbitCrew.mockResolvedValue({
			halo: { today: { 'gpt-5': 3 }, week: { 'gpt-5': 9 }, month: { 'gpt-5': 20 }, rooms: {} },
			calls: {
				today: { 'gpt-5': { n: 5, bad: 0, gone: 0, ms: 1200, tokens: 1000, cost: 0.05 } },
				week: { 'gpt-5': { n: 12, bad: 0, gone: 0, ms: 1200, tokens: 3000, cost: 0.15 } },
				month: { 'gpt-5': { n: 30, bad: 0, gone: 0, ms: 1200, tokens: 9000, cost: 0.4 } },
				latest: { 'gpt-5': { at: now - 60, upstream: 'gpt-5', channel: 'openai' } },
				hours: {},
				running: [],
				feed: [],
				faults: [],
				served: ['gpt-chat'],
				days: []
			}
		});
		const leaveFor = vi.fn();
		const { default: Crew } = await import('./Crew.svelte');
		app = new Crew({
			target: document.body,
			props: { fleet: { tasks: [2, 0, 0], total: 2, today: [1, 0, 0], rank: 0, alloy: 6 }, go: vi.fn(), leaveFor }
		});
		await waitFor(() => q('[data-halo-crew-hero="gpt"]'));
		q<HTMLButtonElement>('[data-halo-crew-hero="gpt"]').click();
		await waitFor(() => q('[data-halo-crew-default="gpt"]'));

		// Set default model and undo
		q<HTMLButtonElement>('[data-halo-crew-default="gpt"]').click();
		await waitFor(() => q('[data-halo-crew-default-undo]'));
		expect(userSettings.saveUserSettingsPatch).toHaveBeenCalledWith('tok', { models: ['gpt-5'] });

		q<HTMLButtonElement>('[data-halo-crew-default-undo]').click();
		await waitFor(() => userSettings.saveUserSettingsPatch.mock.calls.length === 2);
		expect(userSettings.saveUserSettingsPatch).toHaveBeenLastCalledWith('tok', { models: ['claude-sonnet'] });

		// Start a new chat with GPT-5
		q<HTMLButtonElement>('[data-halo-crew-chat="gpt"]').click();
		await sleep();
		expect(leaveFor).toHaveBeenCalledWith('/?models=gpt-5');
	});

	it('Reveal sets gallery album in place and enables studio handoff even when opened outside studio', async () => {
		const { portGo } = await import('./ui');
		const go = vi.fn();
		portGo.set(go);
		const { default: Reveal } = await import('./Reveal.svelte');
		app = new Reveal({
			target: document.body,
			props: {
				image: {
					id: 'img-9',
					url: '/api/v1/files/img-9/content',
					prompt: '海边灯塔与纸船',
					model: 'gpt-image',
					size: '1024x1024',
					createdAt: Date.now()
				},
				title: '第 1 关通过',
				won: { stars: 3, coins: 120, candy: 0 },
				canReturn: false,
				use: vi.fn(),
				next: '',
				onNext: vi.fn(),
				onClose: vi.fn()
			}
		});
		await sleep();

		// Set album directly inside game
		q<HTMLButtonElement>('[data-halo-reveal-album-btn]').click();
		await waitFor(() => q('[data-halo-reveal-album="land"]'));
		q<HTMLButtonElement>('[data-halo-reveal-album="land"]').click();
		await waitFor(() => studioApi.setGalleryAlbum.mock.calls.length === 1);
		expect(studioApi.setGalleryAlbum).toHaveBeenCalledWith('tok', 'img-9', 'land');

		// Hand off to studio closes port via portGo
		q<HTMLButtonElement>('[data-halo-reveal-redraw]').click();
		await sleep();
		expect(go).toHaveBeenCalledWith('/workspace/images?tab=workbench');
		expect(takeHandoff(sessionStorage, 'studio', { ownerId: 'u-ops' })?.text).toBe('海边灯塔与纸船');
		portGo.set(null);
	});

	it('DayLog saves a real workspace note directly without leaving 星港', async () => {
		dayDoneApi.doneThings.mockResolvedValue([
			{ id: 'd1', title: '完成星港双向闭环', at: now - 600, minutes: 25, by: 'Claude', href: '/c/1' }
		]);
		const { default: DayLog } = await import('./DayLog.svelte');
		app = new DayLog({ target: document.body, props: { owner: 'u-ops' } });
		await waitFor(() => q('[data-halo-daylog-pick="all"]'));

		q<HTMLButtonElement>('[data-halo-daylog-pick="all"]').click();
		await sleep();
		q<HTMLButtonElement>('[data-halo-daylog-save-note]').click();
		await waitFor(() => q('[data-halo-daylog-saved="n-101"]'));
		expect(notesApi.createNewNote).toHaveBeenCalledTimes(1);
		expect(notesApi.createNewNote.mock.calls[0][1].content).toContain('完成星港双向闭环');
	});

	it('Alchemy saves brewed recipe as a real Prompt and hands off to Image Studio via portGo', async () => {
		const { portGo } = await import('./ui');
		const go = vi.fn();
		portGo.set(go);
		const { default: Alchemy } = await import('./Alchemy.svelte');
		app = new Alchemy({
			target: document.body,
			props: { use: vi.fn(), canReturn: false, images: [] }
		});
		await sleep();
		// Fill a random brew and boil
		const mixBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('随便配一锅')) as HTMLButtonElement;
		mixBtn.click();
		await sleep();
		const boilBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === '炼成') as HTMLButtonElement;
		boilBtn.click();
		await waitFor(() => q('[data-halo-alchemy-save-prompt]'), 2000);

		q<HTMLButtonElement>('[data-halo-alchemy-save-prompt]').click();
		await waitFor(() => promptsApi.createNewPrompt.mock.calls.length === 1);
		expect(promptsApi.createNewPrompt.mock.calls[0][1].name).toMatch(/^炼金·/);

		q<HTMLButtonElement>('[data-halo-alchemy-studio]').click();
		await sleep();
		expect(go).toHaveBeenCalledWith('/workspace/images?tab=workbench');
		expect(takeHandoff(sessionStorage, 'studio', { ownerId: 'u-ops' })?.text).toBeTruthy();
		portGo.set(null);
	});

	it('Panel opens PortOpsSheet from both header button and Hall button', async () => {
		const { default: Panel } = await import('./Panel.svelte');
		app = new Panel({ target: document.body, props: { place: 'port' } as any });
		await waitFor(() => q('[data-halo-port-hall-ops]'));

		q<HTMLButtonElement>('[data-halo-port-hall-ops]').click();
		await waitFor(() => q('[data-halo-port-ops]'));
		expect(q('[data-halo-ops-pane="dispatch"]')).toBeTruthy();

		// Close sheet, reopen from global header button
		q<HTMLButtonElement>('[data-halo-port-ops] .g-x').click();
		await waitFor(() => !q('[data-halo-port-ops]'));
		q<HTMLButtonElement>('[data-halo-port-ops-btn]').click();
		await waitFor(() => q('[data-halo-port-ops]'));
		expect(q('[data-halo-port-ops]')).toBeTruthy();
	});

	it('WorkScene and workspace play bars provide direct jumps into matching 星港 rooms', async () => {
		const stores = await import('$lib/stores');
		stores.settings.set({ models: ['claude-sonnet'], playLayer: true } as any);
		const { default: WorkScene } = await import('./WorkScene.svelte');
		app = new WorkScene({
			target: document.body,
			props: {
				module: 'cron',
				seed: 'cron-1',
				label: '在跑定时任务',
				who: { model: 'hermes', name: 'Hermes' },
				mood: 'fight'
			}
		});
		await waitFor(() => q('[data-halo-workscene-port="cargo"]'));
		q<HTMLButtonElement>('[data-halo-workscene-port="cargo"]').click();
		expect(launchMod.launch).toHaveBeenCalledWith('cargo');

		app.$destroy();
		document.body.innerHTML = '';

		const { default: CronFleetBar } = await import('./CronFleetBar.svelte');
		app = new CronFleetBar({
			target: document.body,
			props: {
				owner: 'u-ops',
				jobs: [
					{
						id: 'j1',
						name: '日报',
						enabled: true,
						state: 'scheduled',
						last_status: 'ok',
						schedule_display: '每天 9:00',
						repeat: { completed: 5 }
					} as any
				]
			}
		});
		await waitFor(() => q('[data-halo-cron-open-cargo]'));
		q<HTMLButtonElement>('[data-halo-cron-open-cargo]').click();
		expect(launchMod.launch).toHaveBeenCalledWith('cargo');
	});

	it('PortOpsSheet detects pasted URLs for in-place Link Digest, searches Notes/Memories/Knowledge, and operates Task Inbox', async () => {
		notesApi.getNotes.mockResolvedValue([
			{ id: 'n-1', title: '部署复盘', content: '切流量前要看 /health/ready' }
		]);
		notesApi.searchNotes.mockResolvedValue({
			items: [{ id: 'n-2', title: '星港架构', content: '双向操控以预填为主' }],
			total: 1
		});
		memApi.getMemories.mockResolvedValue([
			{ id: 'm-1', content: '回答优先用中文', pinned: false, updated_at: now - 10 }
		]);
		knowledgeApi.getKnowledgeBaseList.mockResolvedValue([
			{ id: 'kb-1', name: '运维知识库', description: '线上排障', files: [{ id: 'f-1', meta: { name: 'deploy.md' } }] }
		]);
		retrievalApi.queryCollection.mockResolvedValue({
			documents: [['发布前用 deploy.sh 检查 /health/busy 归零。']],
			metadatas: [[{ file_id: 'f-1', name: 'deploy.md' }]]
		});
		hermesApi.getTaskInbox.mockResolvedValue({
			attention: [
				{
					id: 'chat:c-unread',
					bucket: 'attention',
					title: '早间巡检报告',
					chat_id: 'c-unread',
					unread: true,
					status_label: '待阅读'
				}
			],
			running: [
				{
					id: 'runner:r-9',
					bucket: 'running',
					title: '后台跑单测',
					stop_ref: 'r-9',
					activity: '正在执行 vitest'
				}
			],
			ended: [
				{
					id: 'team:t-3',
					bucket: 'ended',
					title: '旧协作任务',
					summary: '已完成'
				}
			]
		});

		const { default: PortOpsSheet } = await import('./PortOpsSheet.svelte');
		app = new PortOpsSheet({ target: document.body, props: { onClose: vi.fn(), onOpen: vi.fn() } });
		await waitFor(() => q('[data-halo-ops-input]'));

		// 1. URL detection -> startLinkDigest in place
		const input = q<HTMLTextAreaElement>('[data-halo-ops-input]');
		input.value = '帮我拆这个链接 https://example.com/post';
		input.dispatchEvent(new Event('input'));
		await waitFor(() => q('[data-halo-ops-digest]'));
		q<HTMLButtonElement>('[data-halo-ops-digest]').click();
		await waitFor(() => q('[data-halo-ops-digest-started="ld-1"]'));
		expect(linksApi.startLinkDigest).toHaveBeenCalledWith('tok', '帮我拆这个链接 https://example.com/post');

		// 2. Lookup: Notes -> Memories (pin + 2-step delete) -> Knowledge Base retrieval
		q<HTMLButtonElement>('[data-halo-ops-tab="lookup"]').click();
		await waitFor(() => q('[data-halo-ops-note-hit="n-1"]'));
		const lookupInput = q<HTMLInputElement>('[data-halo-ops-lookup-input]');
		lookupInput.value = '星港';
		lookupInput.dispatchEvent(new Event('input'));
		await sleep();
		q<HTMLButtonElement>('[data-halo-ops-lookup-go]').click();
		await waitFor(() => q('[data-halo-ops-note-hit="n-2"]'));
		expect(notesApi.searchNotes).toHaveBeenCalledWith('tok', '星港', 0, 'updated_at', 8);

		// Memories: pin & two-step delete
		q<HTMLButtonElement>('[data-halo-ops-src="memories"]').click();
		await waitFor(() => q('[data-halo-ops-lookup-input]'));
		lookupInput.value = '';
		lookupInput.dispatchEvent(new Event('input'));
		await waitFor(() => q('[data-halo-ops-mem-hit="m-1"]'));
		q<HTMLButtonElement>('[data-halo-ops-mem-toggle-pin="m-1"]').click();
		await waitFor(() => q('[data-halo-ops-mem-toggle-pin="m-1"]')?.textContent?.includes('取消置顶'));
		expect(memApi.setMemoryPinned).toHaveBeenCalledWith('tok', 'm-1', true);

		q<HTMLButtonElement>('[data-halo-ops-mem-del="m-1"]').click();
		await waitFor(() => q('[data-halo-ops-mem-del="m-1"]')?.textContent?.includes('确定删除'));
		expect(memApi.deleteMemoryById).not.toHaveBeenCalled();
		q<HTMLButtonElement>('[data-halo-ops-mem-del="m-1"]').click();
		await waitFor(() => !q('[data-halo-ops-mem-hit="m-1"]'));
		expect(memApi.deleteMemoryById).toHaveBeenCalledWith('tok', 'm-1');

		// Knowledge Base vector search (zero chat spend)
		q<HTMLButtonElement>('[data-halo-ops-src="knowledge"]').click();
		await waitFor(() => q('[data-halo-ops-kb-select]'));
		const kbInput = q<HTMLInputElement>('[data-halo-ops-lookup-input]');
		kbInput.value = '如何检查 busy';
		kbInput.dispatchEvent(new Event('input'));
		await sleep();
		q<HTMLButtonElement>('[data-halo-ops-lookup-go]').click();
		await waitFor(() => q('[data-halo-ops-kb-hit="0"]'));
		expect(retrievalApi.queryCollection).toHaveBeenCalledWith('tok', ['kb-1'], '如何检查 busy', 5);
		expect(q('[data-halo-ops-kb-hit="0"]')?.textContent).toContain('/health/busy');

		// 3. Task Inbox: mark read, two-step stop, hide ended
		q<HTMLButtonElement>('[data-halo-ops-tab="inbox"]').click();
		await waitFor(() => q('[data-halo-ops-inbox-read="chat:c-unread"]'));
		q<HTMLButtonElement>('[data-halo-ops-inbox-read="chat:c-unread"]').click();
		await waitFor(() => !q('[data-halo-ops-inbox-read="chat:c-unread"]'));
		expect(hermesApi.markHermesChatRead).toHaveBeenCalledWith('tok', 'c-unread');

		q<HTMLButtonElement>('[data-halo-ops-inbox-stop="runner:r-9"]').click();
		await waitFor(() => q('[data-halo-ops-inbox-stop="runner:r-9"]')?.textContent?.includes('确认停止'));
		expect(hermesApi.actOnTaskInboxItem).not.toHaveBeenCalled();
		q<HTMLButtonElement>('[data-halo-ops-inbox-stop="runner:r-9"]').click();
		await waitFor(() => hermesApi.getTaskInbox.mock.calls.length >= 2);
		await sleep();
		expect(hermesApi.actOnTaskInboxItem).toHaveBeenCalledWith('tok', 'runner:r-9', 'stop', 'r-9');

		q<HTMLButtonElement>('[data-halo-ops-inbox-hide="team:t-3"]').click();
		await waitFor(() => !q('[data-halo-ops-inbox-item="team:t-3"]'));
		expect(hermesApi.actOnTaskInboxItem).toHaveBeenLastCalledWith('tok', 'team:t-3', 'hide');
	});

	it('Crew integrates FuelBay quota tab (with fresh refresh) and live partner latency probe; standalone FuelBay jumps to crew', async () => {
		const sampleQuotas = [
			{
				runner: 'officlaude',
				available: true,
				plan: 'Max',
				checked_at: new Date().toISOString(),
				windows: [{ key: 'five_hour', label: '5 小时窗口', utilization: 25 }]
			},
			{
				runner: 'codex',
				available: true,
				plan: 'Pro',
				checked_at: new Date().toISOString(),
				windows: [{ key: 'five_hour', label: '5 小时窗口', utilization: 60 }]
			}
		];
		hermesApi.getOfficialQuotas.mockResolvedValue({ quotas: sampleQuotas, fetched_at: now });
		hermesApi.getOrbitCrew.mockResolvedValue({
			halo: { today: { 'gpt-5': 2 }, week: { 'gpt-5': 5 }, month: { 'gpt-5': 10 }, rooms: {} },
			calls: {
				today: { 'gpt-5': { n: 2, bad: 0, gone: 0, ms: 900, tokens: 500, cost: 0.02 } },
				week: { 'gpt-5': { n: 5, bad: 0, gone: 0, ms: 900, tokens: 1200, cost: 0.05 } },
				month: { 'gpt-5': { n: 10, bad: 0, gone: 0, ms: 900, tokens: 2400, cost: 0.1 } },
				latest: { 'gpt-5': { at: now - 30, upstream: 'gpt-5', channel: 'openai' } },
				hours: {},
				running: [],
				feed: [],
				faults: [],
				served: ['gpt-5'],
				days: []
			}
		});

		const { default: Crew } = await import('./Crew.svelte');
		app = new Crew({
			target: document.body,
			props: { fleet: { tasks: [1, 0, 0], total: 1, today: [1, 0, 0], rank: 0, alloy: 3 }, go: vi.fn(), leaveFor: vi.fn() }
		});
		await waitFor(() => q('[data-halo-crew-hero="gpt"]'));

		// Live latency probe from partner sheet
		q<HTMLButtonElement>('[data-halo-crew-hero="gpt"]').click();
		await waitFor(() => q('[data-halo-crew-probe="gpt"]'));
		q<HTMLButtonElement>('[data-halo-crew-probe="gpt"]').click();
		await waitFor(() => q('[data-halo-crew-probe-result]')?.textContent?.includes('420 ms'));
		expect(hermesApi.probeHermesRoutingModel).toHaveBeenCalledWith('tok', 'gpt-5');

		// Close sheet and switch to FuelBay tab
		const okBtn = Array.from(document.querySelectorAll('[data-halo-crew-sheet="gpt"] button')).find(
			(b) => b.textContent?.trim() === '好'
		) as HTMLButtonElement;
		okBtn.click();
		await sleep();

		q<HTMLButtonElement>('[data-halo-crew-tab="fuel"]').click();
		await waitFor(() => q('[data-halo-crew-fuel] [data-halo-official-quota-card="officlaude"]'));
		expect(hermesApi.getOfficialQuotas).toHaveBeenCalledWith('tok', { fresh: false });
		// Inside Crew port, FuelBay must NOT render the redundant "进调度塔" button
		expect(q('[data-halo-fuel-open-crew]')).toBeFalsy();

		q<HTMLButtonElement>('[data-halo-crew-fuel-refresh]').click();
		await waitFor(() => hermesApi.getOfficialQuotas.mock.calls.length === 2);
		expect(hermesApi.getOfficialQuotas).toHaveBeenLastCalledWith('tok', { fresh: true });

		// Standalone FuelBay (outside port) exposes "进调度塔 ›"
		app.$destroy();
		document.body.innerHTML = '';
		const { default: FuelBay } = await import('./FuelBay.svelte');
		app = new FuelBay({ target: document.body, props: { quotas: sampleQuotas as any } });
		await waitFor(() => q('[data-halo-fuel-open-crew]'));
		q<HTMLButtonElement>('[data-halo-fuel-open-crew]').click();
		expect(launchMod.launch).toHaveBeenCalledWith('crew');
	});

	it('Wardrobe toggles notificationSound / opens gallery, Dex enables playLayer in place, and Diner marks unseen reports read', async () => {
		const stores = await import('$lib/stores');
		const { portGo, holdClose } = await import('./ui');
		const { unseen } = await import('./errands');
		const { get } = await import('svelte/store');

		const go = vi.fn();
		portGo.set(go);

		// 1. Wardrobe sound toggle + frame gallery jump
		stores.settings.set({ models: ['claude-sonnet'], notificationSound: true, playLayer: true } as any);
		const { default: Wardrobe } = await import('./Wardrobe.svelte');
		app = new Wardrobe({ target: document.body });
		await sleep();
		const soundTab = Array.from(document.querySelectorAll('.g-tabs button')).find((b) =>
			b.textContent?.includes('音效')
		) as HTMLButtonElement;
		soundTab.click();
		await waitFor(() => q('[data-halo-wardrobe-sound-toggle]'));
		q<HTMLButtonElement>('[data-halo-wardrobe-sound-toggle]').click();
		await waitFor(() => userSettings.saveUserSettingsPatch.mock.calls.length === 1);
		expect(userSettings.saveUserSettingsPatch).toHaveBeenCalledWith('tok', { notificationSound: false });

		const frameTab = Array.from(document.querySelectorAll('.g-tabs button')).find((b) =>
			b.textContent?.includes('头像框')
		) as HTMLButtonElement;
		frameTab.click();
		await waitFor(() => q('[data-halo-wardrobe-gallery]'));
		q<HTMLButtonElement>('[data-halo-wardrobe-gallery]').click();
		expect(go).toHaveBeenCalledWith('/workspace/images?tab=gallery');

		// 2. Dex turns playLayer on in place
		app.$destroy();
		document.body.innerHTML = '';
		stores.settings.set({ models: ['claude-sonnet'], playLayer: false } as any);
		const { default: Dex } = await import('./Dex.svelte');
		app = new Dex({ target: document.body, props: { go: vi.fn() } });
		await waitFor(() => q('[data-halo-dex-enable-play]'));
		q<HTMLButtonElement>('[data-halo-dex-enable-play]').click();
		await waitFor(() => userSettings.saveUserSettingsPatch.mock.calls.length === 2);
		expect(userSettings.saveUserSettingsPatch).toHaveBeenLastCalledWith('tok', { playLayer: true });

		// 3. Diner closing screen marks unseen report read in place
		app.$destroy();
		document.body.innerHTML = '';
		unseen.set([{ id: 'u1', title: '巡检报告', href: '/c/chat-42', chatId: 'chat-42' }]);
		const { default: Diner } = await import('./Diner.svelte');
		app = new Diner({
			target: document.body,
			props: { fleet: { tasks: [1, 0, 0], total: 1, today: [0, 0, 0], rank: 0, alloy: 0 } }
		});
		await sleep();
		const openBtn = Array.from(document.querySelectorAll('button')).find((b) =>
			b.textContent?.includes('开门营业')
		) as HTMLButtonElement;
		openBtn.click();
		await waitFor(() => q('.nights button'));
		q<HTMLButtonElement>('.nights button').click();
		await waitFor(() => Boolean(get(holdClose)));
		get(holdClose)?.();
		await waitFor(() => Array.from(document.querySelectorAll('button')).some((b) => b.textContent?.includes('提前打烊')));
		const closeEarlyBtn = Array.from(document.querySelectorAll('button')).find((b) =>
			b.textContent?.includes('提前打烊')
		) as HTMLButtonElement;
		closeEarlyBtn.click();
		await waitFor(() => q('[data-halo-diner-unseen-read="u1"]'));
		q<HTMLButtonElement>('[data-halo-diner-unseen-read="u1"]').click();
		await waitFor(() => hermesApi.markHermesChatRead.mock.calls.length === 1);
		expect(hermesApi.markHermesChatRead).toHaveBeenCalledWith('tok', 'chat-42');

		unseen.set([]);
		portGo.set(null);
	});

	it('remaining 8 workspace play bars expose direct jumps into their matching 星港 rooms', async () => {
		const checkBar = async (
			mount: () => Promise<any>,
			selector: string,
			expectedPlace: string
		) => {
			launchMod.launch.mockReset();
			app = await mount();
			await waitFor(() => q(selector));
			q<HTMLButtonElement>(selector).click();
			expect(launchMod.launch).toHaveBeenCalledWith(expectedPlace);
			app.$destroy();
			app = null;
			document.body.innerHTML = '';
		};

		await checkBar(
			async () => {
				const { default: AssistantDexBar } = await import('./AssistantDexBar.svelte');
				return new AssistantDexBar({
					target: document.body,
					props: { rows: [{ id: 'a1', name: '专家甲' }] as any, stats: {}, ready: true }
				});
			},
			'[data-halo-dex-open-crew]',
			'crew'
		);

		await checkBar(
			async () => {
				const { default: ToolboxCraftBar } = await import('./ToolboxCraftBar.svelte');
				return new ToolboxCraftBar({ target: document.body, props: { owner: '' } });
			},
			'[data-halo-tc-open-base]',
			'base'
		);

		await checkBar(
			async () => {
				const { default: PilotLicenseBar } = await import('./PilotLicenseBar.svelte');
				return new PilotLicenseBar({
					target: document.body,
					props: {
						owner: '',
						messageCount: 12,
						totalTokens: 50000,
						models: [{ model_id: 'gpt-5', count: 12 }] as any
					}
				});
			},
			'[data-halo-pl-open-mastery]',
			'mastery'
		);

		await checkBar(
			async () => {
				const { default: DigestScout } = await import('./DigestScout.svelte');
				return new DigestScout({
					target: document.body,
					props: {
						owner: '',
						job: { id: 'dg-1', url: 'https://example.com', status: 'running', step: 'fetch' }
					}
				});
			},
			'[data-halo-scout-open-taste]',
			'taste'
		);

		await checkBar(
			async () => {
				const { default: InspirationBlindBox } = await import('./InspirationBlindBox.svelte');
				return new InspirationBlindBox({
					target: document.body,
					props: {
						owner: '',
						onUse: vi.fn(),
						items: [
							{ id: 'i1', title: '图1', category: '风景' },
							{ id: 'i2', title: '图2', category: '风景' },
							{ id: 'i3', title: '图3', category: '科幻' }
						] as any
					}
				});
			},
			'[data-halo-insp-open-alchemy]',
			'alchemy'
		);

		await checkBar(
			async () => {
				const { default: AutoTower } = await import('./AutoTower.svelte');
				return new AutoTower({
					target: document.body,
					props: { routeId: 'rt-1', status: 'routing', owner: '' }
				});
			},
			'[data-halo-tower-open-crew]',
			'crew'
		);

		await checkBar(
			async () => {
				const { default: PlanAuditBar } = await import('./PlanAuditBar.svelte');
				return new PlanAuditBar({
					target: document.body,
					props: {
						owner: '',
						auditInput: {
							teamId: 'tm-1',
							tasks: [{ key: 't1', title: '任务一', member: 'dev' }],
							members: [{ name: 'dev' }],
							layersCount: 1
						}
					}
				});
			},
			'[data-halo-audit-open-gate]',
			'gate'
		);

		await checkBar(
			async () => {
				const { default: ShipInspectBar } = await import('./ShipInspectBar.svelte');
				return new ShipInspectBar({
					target: document.body,
					props: {
						owner: '',
						teamId: 'tm-2',
						files: [{ path: 'src/app.ts', added: 5, deleted: 1 }] as any
					}
				});
			},
			'[data-halo-inspect-open-gate]',
			'gate'
		);
	});
});
