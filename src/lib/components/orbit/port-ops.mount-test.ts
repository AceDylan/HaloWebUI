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
	createHermesJob: vi.fn(),
	hermesJobAction: vi.fn(),
	getHermesJobOutputs: vi.fn(),
	getHermesJobExecutions: vi.fn(),
	resendJobOutput: vi.fn(),
	steerHermesRun: vi.fn(),
	stopHermesBackgroundRunner: vi.fn(),
	getTaskInbox: vi.fn(),
	getOrbitToday: vi.fn(),
	getOrbitTotals: vi.fn(),
	getOrbitCrew: vi.fn(),
	getOrbitCity: vi.fn(),
	gatewayVersions: vi.fn(),
	getOfficialQuotas: vi.fn(),
	probeHermesRoutingModel: vi.fn(),
	getHermesGateway: vi.fn(),
	switchHermesGatewayPlatform: vi.fn(),
	getHermesExtensions: vi.fn(),
	switchHermesExtension: vi.fn(),
	getHermesRecentErrors: vi.fn(),
	markHermesChatRead: vi.fn(),
	actOnTaskInboxItem: vi.fn()
}));
const notesApi = vi.hoisted(() => ({
	createNewNote: vi.fn(),
	getNotes: vi.fn(async () => []),
	searchNotes: vi.fn(async () => ({ items: [], total: 0 }))
}));
const linksApi = vi.hoisted(() => ({
	startLinkDigest: vi.fn(),
	getLinkDigest: vi.fn(),
	cancelLinkDigest: vi.fn()
}));
const vaultApi = vi.hoisted(() => ({
	searchVaultNotes: vi.fn(),
	getVaultNote: vi.fn(),
	addJournalEntry: vi.fn(),
	journalSavedText: vi.fn((r: { path: string }) => `已记到 ${r.path}`)
}));
const decisionApi = vi.hoisted(() => ({
	getDecisionModel: vi.fn(),
	setDecisionModel: vi.fn()
}));
const videoStudioApi = vi.hoisted(() => ({
	getPcStatus: vi.fn()
}));
const knowledgeApi = vi.hoisted(() => ({
	getKnowledgeBaseList: vi.fn(async () => [])
}));
const retrievalApi = vi.hoisted(() => ({
	queryCollection: vi.fn(async () => ({ documents: [[]], metadatas: [[]] }))
}));
const autoApi = vi.hoisted(() => ({
	correctAutoRoute: vi.fn(),
	listAutoCorrections: vi.fn(async () => []),
	forgetAutoCorrection: vi.fn(async () => true)
}));
const chatsApi = vi.hoisted(() => ({
	getChatList: vi.fn(async () => []),
	getChatListBySearchText: vi.fn(async () => []),
	getPinnedChatList: vi.fn(async () => []),
	toggleChatPinnedStatusById: vi.fn(async () => ({ ok: true })),
	archiveChatById: vi.fn(async () => ({ ok: true }))
}));
const bookmarksApi = vi.hoisted(() => ({
	getBookmarks: vi.fn(async () => []),
	searchBookmarks: vi.fn(async () => []),
	getBookmarkContent: vi.fn(async () => ({ chat_id: 'c1', message_id: 'm1', content: '完整收藏正文' })),
	removeBookmark: vi.fn(async () => true)
}));
const imgDefaultApi = vi.hoisted(() => ({
	getImageDefaultModel: vi.fn(async () => ({
		model: null,
		name: null,
		available: true,
		default_id: 'img-gpt',
		candidates: [],
		hermes_wanted: { engine: 'gpt-image', google_model: '', same_model: true }
	})),
	setImageDefaultModel: vi.fn(async (_t: string, model: string | null) => ({
		model,
		name: model,
		available: true,
		default_id: 'img-gpt',
		candidates: [],
		hermes_wanted: { engine: 'gpt-image', google_model: '', same_model: true }
	}))
}));
const teamsApi = vi.hoisted(() => ({
	listTeams: vi.fn(async () => ({ teams: [], next: null, total: 0, counts: null })),
	approveTeam: vi.fn(async () => ({ ok: true })),
	cancelTeam: vi.fn(async () => ({ ok: true })),
	getTeam: vi.fn(async (_t: string, id: string) => ({
		team: { id, plan: { summary: '先查再改', members: [{ name: '小甲', role: '工程师', executor: 'codex' }], tasks: [{ key: 'a', title: '修星港按钮', description: '', member: '小甲', depends_on: [] }] } }
	}))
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
	getAsked: vi.fn(async () => []),
	markPromptUsed: vi.fn()
}));
const openaiApi = vi.hoisted(() => ({
	generateOpenAIChatCompletion: vi.fn()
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
	getKeptCompares: vi.fn(async () => ({ rows: [] })),
	getImageTaste: vi.fn(async () => ({ themes: [] }))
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
vi.mock('$lib/apis/vault', () => vaultApi);
vi.mock('$lib/apis/decision-model', () => decisionApi);
vi.mock('$lib/apis/video-studio', () => videoStudioApi);
vi.mock('$lib/apis/knowledge', () => knowledgeApi);
vi.mock('$lib/apis/retrieval', () => retrievalApi);
vi.mock('$lib/apis/auto', () => autoApi);
vi.mock('$lib/apis/chats', () => chatsApi);
vi.mock('$lib/apis/bookmarks', () => bookmarksApi);
vi.mock('$lib/apis/image-default-model', () => imgDefaultApi);
vi.mock('$lib/apis/teams', () => teamsApi);
vi.mock('$lib/apis/memories', () => memApi);
vi.mock('$lib/apis/prompts', () => promptsApi);
vi.mock('$lib/apis/prompts/use', () => promptsUseApi);
vi.mock('$lib/apis/openai', () => openaiApi);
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
	hermesApi.createHermesJob.mockReset().mockImplementation(async (_t: string, fields: any) => ({
		id: 'job-created-1',
		name: fields.name,
		prompt: fields.prompt,
		schedule_display: fields.schedule,
		repeat: { interval_hours: 24 },
		deliver: fields.deliver || 'local',
		enabled: true,
		state: 'scheduled',
		created_at: now,
		last_run_at: null,
		next_run_at: now + 3600,
		last_status: null
	}));
	hermesApi.hermesJobAction.mockReset().mockResolvedValue({ ok: true });
	hermesApi.getHermesJobOutputs.mockReset().mockResolvedValue([
		{ name: '2027-01-02_08-00.md', size: 128, content: '巡检全部正常', truncated: false }
	]);
	hermesApi.getHermesJobExecutions.mockReset().mockResolvedValue([
		{
			status: 'completed',
			source: 'builtin',
			claimed_at: null,
			started_at: '2027-01-02T08:00:00+08:00',
			finished_at: '2027-01-02T08:01:00+08:00',
			scheduled_at: null,
			delivery: 'delivered',
			error: null
		}
	]);
	hermesApi.resendJobOutput.mockReset().mockResolvedValue({ sent: true });
	hermesApi.steerHermesRun.mockReset().mockResolvedValue({ accepted: true, run_id: 'r-steer-1' });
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
	hermesApi.getHermesGateway.mockReset().mockResolvedValue({
		gateway: { state: 'running', active: 1 },
		estop: { engaged: false, reason: null },
		platforms: [
			{ id: 'telegram', label: 'Telegram', state: 'connected', enabled: true, configured: true, switchable: true, error: null },
			{ id: 'qq', label: 'QQ', state: 'disconnected', enabled: false, configured: true, switchable: true, error: null }
		]
	});
	hermesApi.switchHermesGatewayPlatform.mockReset().mockResolvedValue({
		gateway: { state: 'running', active: 1 },
		estop: { engaged: false, reason: null },
		platforms: [
			{ id: 'telegram', label: 'Telegram', state: 'disconnected', enabled: false, configured: true, switchable: true, error: null },
			{ id: 'qq', label: 'QQ', state: 'disconnected', enabled: false, configured: true, switchable: true, error: null }
		]
	});
	hermesApi.getHermesExtensions.mockReset().mockResolvedValue({
		plugins: [{ name: 'halowebui-teams', description: '协作台插件', source: 'custom', enabled: true, switchable: true }],
		skills: [{ name: 'code-review', category: 'dev', description: '代码审查', enabled: true }],
		plugins_apply_on_restart: true
	});
	hermesApi.switchHermesExtension.mockReset().mockResolvedValue({
		plugins: [{ name: 'halowebui-teams', description: '协作台插件', source: 'custom', enabled: false, switchable: true }],
		skills: [{ name: 'code-review', category: 'dev', description: '代码审查', enabled: true }],
		plugins_apply_on_restart: true
	});
	hermesApi.getHermesRecentErrors.mockReset().mockResolvedValue([
		{ at: '2027-01-02T20:10:00Z', level: 'ERROR', logger: 'gateway.tg', message: 'poll timeout', detail: null, count: 2 }
	]);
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
	linksApi.getLinkDigest.mockReset().mockResolvedValue({
		id: 'ld-1',
		url: 'https://example.com/post',
		title: '示例文章',
		status: 'running',
		step: 'summarize',
		text: ''
	});
	linksApi.cancelLinkDigest.mockReset().mockResolvedValue({ ok: true });
	vaultApi.searchVaultNotes.mockReset().mockResolvedValue({
		enabled: true,
		notes: [
			{
				path: '知识库/部署规范.md',
				title: '部署规范',
				folder: '知识库',
				snippet: '切换前检查 /health/busy 归零',
				updated_at: now
			}
		]
	});
	vaultApi.getVaultNote.mockReset().mockResolvedValue({
		path: '知识库/部署规范.md',
		title: '部署规范',
		content: '# 部署规范\n\n切换前务必确认 /health/busy 归零并保留 DB 快照。',
		truncated: false,
		size: 80,
		host_path: null
	});
	vaultApi.addJournalEntry.mockReset().mockResolvedValue({
		ok: true,
		action: 'appended',
		path: '日志/2027-01-02.md'
	});
	vaultApi.journalSavedText.mockReset().mockImplementation((r: { path: string }) => `已记到 ${r.path}`);
	decisionApi.getDecisionModel.mockReset().mockResolvedValue({
		model: 'gpt-5',
		name: 'GPT-5',
		kind: 'text',
		available: true,
		candidates: [
			{ id: 'gpt-5', name: 'GPT-5', connection: 'c1', kind: 'text' },
			{ id: 'claude-sonnet', name: 'Claude Sonnet', connection: 'c2', kind: 'text' }
		]
	});
	decisionApi.setDecisionModel.mockReset().mockImplementation(async (_t: string, model: string | null) => ({
		model,
		name: model === 'claude-sonnet' ? 'Claude Sonnet' : model === 'gpt-5' ? 'GPT-5' : null,
		kind: model ? 'text' : null,
		available: true,
		candidates: [
			{ id: 'gpt-5', name: 'GPT-5', connection: 'c1', kind: 'text' },
			{ id: 'claude-sonnet', name: 'Claude Sonnet', connection: 'c2', kind: 'text' }
		]
	}));
	videoStudioApi.getPcStatus.mockReset().mockResolvedValue({ state: 'ready', checkedAt: now });
	knowledgeApi.getKnowledgeBaseList.mockReset().mockResolvedValue([]);
	retrievalApi.queryCollection.mockReset().mockResolvedValue({ documents: [[]], metadatas: [[]] });
	memApi.addNewMemory.mockReset().mockResolvedValue({ id: 'm-202', content: '优先写单测' });
	memApi.getMemories.mockReset().mockResolvedValue([]);
	memApi.deleteMemoryById.mockReset().mockResolvedValue(true);
	memApi.setMemoryPinned.mockReset().mockResolvedValue(true);
	promptsApi.createNewPrompt.mockReset().mockResolvedValue({ id: 'p-303' });
	promptsApi.deletePromptById.mockReset().mockResolvedValue(true);
	promptsApi.getPromptList.mockReset().mockResolvedValue({
		items: [{ id: 'p1', name: '代码体检', command: '/review', content: '请检查这段代码的边界条件' }],
		total: 1
	});
	promptsUseApi.getAsked.mockReset().mockResolvedValue([]);
	openaiApi.generateOpenAIChatCompletion.mockReset().mockResolvedValue({
		choices: [{ message: { content: '这是一份清晰的盲战回答' } }]
	});
	teamsApi.listTeams.mockReset().mockResolvedValue({ teams: [], next: null, total: 0, counts: null });
	teamsApi.approveTeam.mockReset().mockResolvedValue({ ok: true });
	teamsApi.cancelTeam.mockReset().mockResolvedValue({ ok: true });
	studioApi.setGalleryAlbum.mockReset().mockResolvedValue(true);
	studioApi.setGalleryFavorite.mockReset().mockResolvedValue(true);
	studioApi.getImageTaste.mockReset().mockResolvedValue({ themes: [] });
	chatsApi.getChatList.mockReset().mockResolvedValue([]);
	chatsApi.getChatListBySearchText.mockReset().mockResolvedValue([]);
	chatsApi.getPinnedChatList.mockReset().mockResolvedValue([]);
	chatsApi.toggleChatPinnedStatusById.mockReset().mockResolvedValue({ ok: true });
	chatsApi.archiveChatById.mockReset().mockResolvedValue({ ok: true });
	bookmarksApi.getBookmarks.mockReset().mockResolvedValue([]);
	bookmarksApi.searchBookmarks.mockReset().mockResolvedValue([]);
	bookmarksApi.getBookmarkContent.mockReset().mockResolvedValue({
		chat_id: 'c-bm',
		message_id: 'm-bm',
		content: '收藏的完整正文内容'
	});
	bookmarksApi.removeBookmark.mockReset().mockResolvedValue(true);
	imgDefaultApi.getImageDefaultModel.mockReset().mockResolvedValue({
		model: null,
		name: null,
		available: true,
		default_id: 'img-gpt',
		candidates: [],
		hermes_wanted: { engine: 'gpt-image', google_model: '', same_model: true }
	});
	imgDefaultApi.setImageDefaultModel.mockReset().mockImplementation(async (_t: string, model: string | null) => ({
		model,
		name: model,
		available: true,
		default_id: 'img-gpt',
		candidates: [
			{ id: 'img-gpt', name: 'GPT Image', connection: 'c1', provider: 'openai' },
			{ id: 'img-banana', name: 'Nano Banana', connection: 'c2', provider: 'google' }
		],
		hermes_wanted: { engine: 'gpt-image', google_model: '', same_model: true }
	}));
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

	it('PortOpsSheet lookup searches and operates real Chats (pin/archive+undo/open) and Bookmarks (feed/2-step remove)', async () => {
		chatsApi.getChatList.mockResolvedValue([
			{ id: 'c-1', title: '星港需求对齐', updated_at: now - 30 }
		]);
		chatsApi.getChatListBySearchText.mockResolvedValue([
			{ id: 'c-2', title: '部署排障记录', updated_at: now - 60 }
		]);
		bookmarksApi.getBookmarks.mockResolvedValue([
			{
				id: 'bm-1',
				chat_id: 'c-bm',
				message_id: 'm-bm',
				role: 'assistant',
				excerpt: '检查 /health/ready 再切换流量',
				created_at: now - 100,
				chat_title: '发布守则',
				chat_archived: false
			}
		]);

		const onClose = vi.fn();
		const onOpen = vi.fn();
		const { default: PortOpsSheet } = await import('./PortOpsSheet.svelte');
		app = new PortOpsSheet({ target: document.body, props: { onClose, onOpen } });
		await waitFor(() => q('[data-halo-ops-tab="lookup"]'));

		// 1. Chats lookup: list -> pin -> archive & undo -> search -> open
		q<HTMLButtonElement>('[data-halo-ops-tab="lookup"]').click();
		await sleep();
		q<HTMLButtonElement>('[data-halo-ops-src="chats"]').click();
		await waitFor(() => q('[data-halo-ops-chat-hit="c-1"]'));

		q<HTMLButtonElement>('[data-halo-ops-chat-pin="c-1"]').click();
		await waitFor(() => q('[data-halo-ops-chat-pin="c-1"]')?.textContent?.includes('取消置顶'));
		expect(chatsApi.toggleChatPinnedStatusById).toHaveBeenCalledWith('tok', 'c-1');

		q<HTMLButtonElement>('[data-halo-ops-chat-archive="c-1"]').click();
		await waitFor(() => q('[data-halo-ops-chat-undo]'));
		expect(chatsApi.archiveChatById).toHaveBeenCalledWith('tok', 'c-1');

		q<HTMLButtonElement>('[data-halo-ops-chat-undo]').click();
		await waitFor(() => chatsApi.archiveChatById.mock.calls.length === 2);
		expect(chatsApi.archiveChatById).toHaveBeenLastCalledWith('tok', 'c-1');

		const searchInput = q<HTMLInputElement>('[data-halo-ops-lookup-input]');
		searchInput.value = '部署';
		searchInput.dispatchEvent(new Event('input'));
		await sleep();
		q<HTMLButtonElement>('[data-halo-ops-lookup-go]').click();
		await waitFor(() => q('[data-halo-ops-chat-hit="c-2"]'));
		expect(chatsApi.getChatListBySearchText).toHaveBeenCalledWith('tok', '部署', 1);

		q<HTMLButtonElement>('[data-halo-ops-chat-open="c-2"]').click();
		expect(onClose).toHaveBeenCalled();
		expect(onOpen).toHaveBeenCalledWith('/c/c-2');

		// 2. Bookmarks lookup: clear query to list all, feed full content to dispatch, then two-step remove
		searchInput.value = '';
		searchInput.dispatchEvent(new Event('input'));
		await sleep();
		q<HTMLButtonElement>('[data-halo-ops-src="bookmarks"]').click();
		await waitFor(() => q('[data-halo-ops-bm-hit="bm-1"]'));

		q<HTMLButtonElement>('[data-halo-ops-bm-del="bm-1"]').click();
		await waitFor(() => q('[data-halo-ops-bm-del="bm-1"]')?.textContent?.includes('确定移出'));
		expect(bookmarksApi.removeBookmark).not.toHaveBeenCalled();

		q<HTMLButtonElement>('[data-halo-ops-bm-feed="bm-1"]').click();
		await waitFor(() => q('[data-halo-ops-pane="dispatch"]'));
		expect(q<HTMLTextAreaElement>('[data-halo-ops-input]').value).toBe('收藏的完整正文内容');

		// Re-open bookmarks and complete two-step removal
		q<HTMLButtonElement>('[data-halo-ops-tab="lookup"]').click();
		await waitFor(() => q('[data-halo-ops-bm-del="bm-1"]'));
		q<HTMLButtonElement>('[data-halo-ops-bm-del="bm-1"]').click();
		await waitFor(() => q('[data-halo-ops-bm-del="bm-1"]')?.textContent?.includes('确定移出'));
		q<HTMLButtonElement>('[data-halo-ops-bm-del="bm-1"]').click();
		await waitFor(() => !q('[data-halo-ops-bm-hit="bm-1"]'));
		expect(bookmarksApi.removeBookmark).toHaveBeenCalledWith('tok', 'bm-1');
	});

	it('Taste adopts blind-test chat & image winners as real defaults (with undo) and starts chat', async () => {
		const { keepPick, shortOf } = await import('./blind');
		const saveMod = await import('./save');
		const s = baseSave();
		keepPick(s, 'd', 'r-d1', ['gpt-5', 'claude-sonnet'], 'gpt-5', new Map([['gpt-5', 'GPT-5'], ['claude-sonnet', 'Claude Sonnet']]));
		keepPick(s, 'i', 'r-i1', ['img-banana', 'img-gpt'], 'img-banana', new Map([['img-banana', 'Nano Banana'], ['img-gpt', 'GPT Image']]));
		saveMod.save.set(s);

		imgDefaultApi.getImageDefaultModel.mockResolvedValue({
			model: 'img-gpt',
			name: 'GPT Image',
			available: true,
			default_id: 'img-gpt',
			candidates: [
				{ id: 'img-gpt', name: 'GPT Image', connection: 'c1', provider: 'openai' },
				{ id: 'img-banana', name: 'Nano Banana', connection: 'c2', provider: 'google' }
			],
			hermes_wanted: { engine: 'gpt-image', google_model: '', same_model: true }
		});

		const leave = vi.fn();
		const { default: Taste } = await import('./Taste.svelte');
		app = new Taste({ target: document.body, props: { leave } });

		const gptKey = shortOf('gpt-5');
		const bananaKey = shortOf('img-banana');
		await waitFor(() => q(`[data-halo-taste-chat-default="${gptKey}"]`) && q(`[data-halo-taste-img-default="${bananaKey}"]`));

		// Adopt chat default + undo
		q<HTMLButtonElement>(`[data-halo-taste-chat-default="${gptKey}"]`).click();
		await waitFor(() => q('[data-halo-taste-chat-undo]'));
		expect(userSettings.saveUserSettingsPatch).toHaveBeenCalledWith('tok', { models: ['gpt-5'] });

		q<HTMLButtonElement>('[data-halo-taste-chat-undo]').click();
		await waitFor(() => userSettings.saveUserSettingsPatch.mock.calls.length === 2);
		expect(userSettings.saveUserSettingsPatch).toHaveBeenLastCalledWith('tok', { models: ['claude-sonnet'] });

		// Adopt image default + undo
		q<HTMLButtonElement>(`[data-halo-taste-img-default="${bananaKey}"]`).click();
		await waitFor(() => q('[data-halo-taste-img-undo]'));
		expect(imgDefaultApi.setImageDefaultModel).toHaveBeenCalledWith('tok', 'img-banana');

		q<HTMLButtonElement>('[data-halo-taste-img-undo]').click();
		await waitFor(() => imgDefaultApi.setImageDefaultModel.mock.calls.length === 2);
		expect(imgDefaultApi.setImageDefaultModel).toHaveBeenLastCalledWith('tok', 'img-gpt');

		// Start new chat with blind-test chat winner
		q<HTMLButtonElement>(`[data-halo-taste-chat-go="${gptKey}"]`).click();
		await sleep();
		expect(leave).toHaveBeenCalled();
		expect(nav.goto).toHaveBeenCalledWith('/?models=gpt-5');
	});

	it('Treasure manages selected gallery image in place; Awards saves weekly note; FeatWall jumps to real work or port room', async () => {
		const { portGo } = await import('./ui');
		const go = vi.fn();
		portGo.set(go);

		// 1. Treasure picked wall image ops
		const sampleImg = {
			id: 'pic-7',
			url: '/api/v1/files/pic-7/content',
			title: '星港日出',
			prompt: '金色星港日出与停泊飞船',
			model: 'img-banana',
			size: '1024x1024',
			createdAt: Date.now(),
			favorite: false
		};
		const { default: Treasure } = await import('./Treasure.svelte');
		app = new Treasure({
			target: document.body,
			props: { images: [sampleImg], use: vi.fn(), canReturn: false }
		});
		await waitFor(() => q('[data-halo-treasure-picked-ops="pic-7"]'));

		q<HTMLButtonElement>('[data-halo-treasure-fav="pic-7"]').click();
		await waitFor(() => q('[data-halo-treasure-fav="pic-7"]')?.textContent?.includes('已收藏'));
		expect(studioApi.setGalleryFavorite).toHaveBeenCalledWith('tok', 'pic-7', true);

		q<HTMLButtonElement>('[data-halo-treasure-album-btn]').click();
		await waitFor(() => q('[data-halo-treasure-set-album="land"]'));
		q<HTMLButtonElement>('[data-halo-treasure-set-album="land"]').click();
		await waitFor(() => studioApi.setGalleryAlbum.mock.calls.length === 1);
		expect(studioApi.setGalleryAlbum).toHaveBeenCalledWith('tok', 'pic-7', 'land');

		q<HTMLButtonElement>('[data-halo-treasure-redraw="pic-7"]').click();
		await sleep();
		expect(go).toHaveBeenCalledWith('/workspace/images?tab=workbench');
		expect(takeHandoff(sessionStorage, 'studio', { ownerId: 'u-ops' })?.text).toBe('金色星港日出与停泊飞船');

		// 2. Awards weekly note export
		app.$destroy();
		document.body.innerHTML = '';
		const voyagesMod = await import('./voyages');
		voyagesMod.voyages.set([
			{
				id: 'v1',
				agent: 'officlaude',
				at: new Date('2026-12-23T10:00:00+08:00').getTime() / 1000,
				minutes: 15,
				work: 12,
				title: '完成任务'
			} as any
		]);
		const { default: Awards } = await import('./Awards.svelte');
		app = new Awards({ target: document.body });
		await waitFor(() => q('[data-halo-awards-save-note]'));
		q<HTMLButtonElement>('[data-halo-awards-save-note]').click();
		await waitFor(() => q('[data-halo-awards-saved="n-101"]'));
		expect(notesApi.createNewNote).toHaveBeenCalledTimes(1);
		expect(notesApi.createNewNote.mock.calls[0][1].content).toContain('每周航线战报');
		voyagesMod.voyages.set([]);

		// 3. FeatWall real page + 星港 room jumps
		app.$destroy();
		document.body.innerHTML = '';
		go.mockReset();
		const goPlace = vi.fn();
		const { featRows } = await import('./feats');
		const rows = featRows(
			{
				deeds: { tasks: [0, 0, 0], trio: 0, day: 0, row: 0, week: 0, longest: 0, work: 0, total: 0, first: 0 } as any,
				totals: { pictures: 5 },
				save: baseSave(),
				stamps: 0,
				portLevel: 1
			},
			true
		);
		const { default: FeatWall } = await import('./FeatWall.svelte');
		app = new FeatWall({ target: document.body, props: { rows, go: goPlace } });
		await sleep();

		const paintBtn = Array.from(document.querySelectorAll('.feat')).find((b) =>
			b.textContent?.includes('小画家')
		) as HTMLButtonElement;
		paintBtn.click();
		await waitFor(() => q('[data-halo-feat-go-real="paint"]'));
		q<HTMLButtonElement>('[data-halo-feat-go-real="paint"]').click();
		expect(go).toHaveBeenCalledWith('/workspace/images?tab=workbench');

		const portBtn = Array.from(document.querySelectorAll('.feat')).find((b) =>
			b.textContent?.includes('灯塔看守')
		) as HTMLButtonElement;
		portBtn.click();
		await waitFor(() => q('[data-halo-feat-go-port="port"]'));
		q<HTMLButtonElement>('[data-halo-feat-go-port="port"]').click();
		expect(goPlace).toHaveBeenCalledWith('base');

		portGo.set(null);
	});

	it('remaining 12 workspace play bars expose direct jumps into their matching 星港 rooms', async () => {
		const checkBar = async (mount: () => Promise<any>, selector: string, expectedPlace: string) => {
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
				const { default: ChatSortBar } = await import('./ChatSortBar.svelte');
				return new ChatSortBar({
					target: document.body,
					props: {
						owner: '',
						chats: [{ id: 'c1', title: '未归类对话', folder_id: null }] as any,
						folders: [{ id: 'f1', name: '工程' }] as any,
						onMoveFolder: vi.fn(async () => {})
					}
				});
			},
			'[data-halo-sort-open-port]',
			'port'
		);

		await checkBar(
			async () => {
				const { default: InboxSweepBar } = await import('./InboxSweepBar.svelte');
				return new InboxSweepBar({
					target: document.body,
					props: { owner: '', counts: { attention: 1, running: 0, unread: 1, total: 2 } as any }
				});
			},
			'[data-halo-sweep-open-cargo]',
			'cargo'
		);

		await checkBar(
			async () => {
				const { default: MemoryVaultBar } = await import('./MemoryVaultBar.svelte');
				return new MemoryVaultBar({ target: document.body, props: { owner: '', ratio: 0.65 } });
			},
			'[data-halo-vault-open-crew]',
			'crew'
		);

		await checkBar(
			async () => {
				const { default: FaultDoctorBar } = await import('./FaultDoctorBar.svelte');
				return new FaultDoctorBar({
					target: document.body,
					props: { owner: '', errorText: '429 rate limit exceeded', messageId: 'm1' }
				});
			},
			'[data-halo-fault-open-gate]',
			'gate'
		);

		await checkBar(
			async () => {
				const { default: WebSearchScoutBar } = await import('./WebSearchScoutBar.svelte');
				return new WebSearchScoutBar({
					target: document.body,
					props: { owner: '', query: 'svelte', urls: ['https://svelte.dev/docs'] }
				});
			},
			'[data-halo-ws-open-taste]',
			'taste'
		);

		await checkBar(
			async () => {
				const { default: ChatBlindBar } = await import('./ChatBlindBar.svelte');
				return new ChatBlindBar({
					target: document.body,
					props: {
						owner: '',
						rowId: 'cb-1',
						pickedId: 'm1',
						items: [
							{ id: 'm1', model: 'gpt-5', label: 'GPT-5' },
							{ id: 'm2', model: 'claude-sonnet', label: 'Claude' }
						]
					}
				});
			},
			'[data-halo-chat-blind-open-taste]',
			'taste'
		);

		await checkBar(
			async () => {
				const { default: PromptForgeBar } = await import('./PromptForgeBar.svelte');
				return new PromptForgeBar({
					target: document.body,
					props: { owner: '', messageId: 'im-1', prompt: '星空灯塔', live: true }
				});
			},
			'[data-halo-forge-open-alchemy]',
			'alchemy'
		);

		await checkBar(
			async () => {
				const { default: PrepPolishBar } = await import('./PrepPolishBar.svelte');
				return new PrepPolishBar({
					target: document.body,
					props: { owner: '', running: true, steps: [{ label: '构思', done: false }] as any }
				});
			},
			'[data-halo-pp-open-alchemy]',
			'alchemy'
		);

		await checkBar(
			async () => {
				const { default: VideoClapper } = await import('./VideoClapper.svelte');
				return new VideoClapper({
					target: document.body,
					props: {
						owner: '',
						live: true,
						task: { chatId: 'vc-1', state: 'running', title: '航拍星港' } as any
					}
				});
			},
			'[data-halo-clapper-open-treasure]',
			'treasure'
		);

		await checkBar(
			async () => {
				const { default: RadioDeckBar } = await import('./RadioDeckBar.svelte');
				return new RadioDeckBar({
					target: document.body,
					props: {
						owner: '',
						status: 'ended',
						active: false,
						lines: [
							{ id: 1, role: 'user', text: '今天把部署脚本顺一遍，确保没有遗漏项' },
							{ id: 2, role: 'assistant', text: '好的，已经核对了快照与回滚路径，并列出确认清单' },
							{ id: 3, role: 'user', text: '顺便把收件箱和星港联动的改动一并记下来' },
							{ id: 4, role: 'assistant', text: '明白，已整理待办和关键文件路径供你复核' },
							{ id: 5, role: 'user', text: '很好，待会我按这份清单逐项复盘一下' }
						]
					}
				});
			},
			'[data-halo-rd-open-port]',
			'port'
		);

		await checkBar(
			async () => {
				const { default: VoyageLogBar } = await import('./VoyageLogBar.svelte');
				return new VoyageLogBar({
					target: document.body,
					props: {
						owner: '',
						chatId: 'vl-1',
						rows: Array.from({ length: 8 }, (_, i) => ({
							id: `r-${i}`,
							role: i % 2 === 0 ? 'user' : 'assistant',
							text: `第 ${i + 1} 段较长的航线讨论记录内容，包含技术细节与检查步骤`.repeat(3)
						})) as any
					}
				});
			},
			'[data-halo-vl-open-voyage]',
			'voyage'
		);

		await checkBar(
			async () => {
				const { default: ToolChainBar } = await import('./ToolChainBar.svelte');
				return new ToolChainBar({
					target: document.body,
					props: {
						owner: '',
						groupId: 'tc-1',
						calls: [
							{ name: 'read_file', status: 'done' },
							{ name: 'run_command', status: 'done' }
						] as any
					}
				});
			},
			'[data-halo-tl-open-crew]',
			'crew'
		);
	});

	it('PortOpsSheet saves/deletes prompts in place and approves/cancels active Teams with two-step confirm', async () => {
		teamsApi.listTeams.mockResolvedValue({
			teams: [
				{
					id: 'tm-wait',
					title: '星港联调方案',
					goal: '优化交互',
					status: 'plan_ready',
					updated_at: now - 20,
					task_count: 3,
					plan: { project: { name: 'HaloWebUI' } }
				},
				{
					id: 'tm-run',
					title: '文档巡检团队',
					goal: '巡检',
					status: 'running',
					updated_at: now - 10,
					task_count: 2,
					progress: { done: 1, running: 1, attention: 0 }
				}
			] as any,
			next: null,
			total: 2,
			counts: null
		});

		const onClose = vi.fn();
		const onOpen = vi.fn();
		const { default: PortOpsSheet } = await import('./PortOpsSheet.svelte');
		app = new PortOpsSheet({ target: document.body, props: { onClose, onOpen } });
		await waitFor(() => q('[data-halo-ops-prompt="p1"]'));

		// 1. Save dispatch text as prompt & undo
		const input = q<HTMLTextAreaElement>('[data-halo-ops-input]');
		input.value = '帮我做一次发布前检查清单';
		input.dispatchEvent(new Event('input'));
		await sleep();
		q<HTMLButtonElement>('[data-halo-ops-save-prompt]').click();
		await waitFor(() => q('[data-halo-ops-prompt-undo]'));
		expect(promptsApi.createNewPrompt).toHaveBeenCalledTimes(1);
		expect(promptsApi.createNewPrompt.mock.calls[0][1].content).toBe('帮我做一次发布前检查清单');

		q<HTMLButtonElement>('[data-halo-ops-prompt-undo]').click();
		await waitFor(() => promptsApi.deletePromptById.mock.calls.length === 1);
		expect(promptsApi.deletePromptById).toHaveBeenCalledWith('tok', 'p-303');

		// 2. Lookup -> Prompts tab: fill & two-step delete
		q<HTMLButtonElement>('[data-halo-ops-tab="lookup"]').click();
		await sleep();
		q<HTMLButtonElement>('[data-halo-ops-src="prompts"]').click();
		await waitFor(() => q('[data-halo-ops-prompt-hit="p1"]'));

		q<HTMLButtonElement>('[data-halo-ops-prompt-del="p1"]').click();
		await waitFor(() => q('[data-halo-ops-prompt-del="p1"]')?.textContent?.includes('确定删除'));
		expect(promptsApi.deletePromptById).toHaveBeenCalledTimes(1);
		q<HTMLButtonElement>('[data-halo-ops-prompt-del="p1"]').click();
		await waitFor(() => !q('[data-halo-ops-prompt-hit="p1"]'));
		expect(promptsApi.deletePromptById).toHaveBeenLastCalledWith('tok', 'p1');

		// 3. Inbox -> Active Teams two-step approve & two-step cancel
		q<HTMLButtonElement>('[data-halo-ops-tab="inbox"]').click();
		await waitFor(() => q('[data-halo-ops-team-approve="tm-wait"]'));

		q<HTMLButtonElement>('[data-halo-ops-team-approve="tm-wait"]').click();
		await waitFor(() => q('[data-halo-ops-team-approve="tm-wait"]')?.textContent?.includes('确认批准'));
		expect(teamsApi.approveTeam).not.toHaveBeenCalled();
		// what one says yes to lies open first
		expect(q('[data-halo-ops-team-plan="tm-wait"]')?.textContent).toMatch(/先查再改.*修星港按钮.*小甲 · codex/s);
		q<HTMLButtonElement>('[data-halo-ops-team-approve="tm-wait"]').click();
		await waitFor(() => teamsApi.listTeams.mock.calls.length >= 2);
		await sleep();
		expect(teamsApi.approveTeam).toHaveBeenCalledWith('tok', 'tm-wait');

		await waitFor(() => q('[data-halo-ops-team-cancel="tm-run"]'));
		q<HTMLButtonElement>('[data-halo-ops-team-cancel="tm-run"]').click();
		await waitFor(() => q('[data-halo-ops-team-cancel="tm-run"]')?.textContent?.includes('确认取消'));
		expect(teamsApi.cancelTeam).not.toHaveBeenCalled();
		q<HTMLButtonElement>('[data-halo-ops-team-cancel="tm-run"]').click();
		await waitFor(() => !q('[data-halo-ops-team="tm-run"]'));
		expect(teamsApi.cancelTeam).toHaveBeenCalledWith('tok', 'tm-run');
	});

	it('Dorm, StampBook, and Voyage dispatch pilot runner commands and Tower reruns failed cron nests in place', async () => {
		const { portGo } = await import('./ui');
		const { nests } = await import('./errands');
		const voyagesMod = await import('./voyages');
		const go = vi.fn();
		portGo.set(go);

		// 1. Dorm dispatch
		const onClose = vi.fn();
		const { default: Dorm } = await import('./Dorm.svelte');
		app = new Dorm({ target: document.body, props: { onClose } });
		await waitFor(() => q('[data-halo-dorm-dispatch="1"]'));
		q<HTMLButtonElement>('[data-halo-dorm-dispatch="1"]').click();
		await sleep();
		expect(onClose).toHaveBeenCalled();
		expect(go).toHaveBeenCalledWith('/?models=hermes-agent');
		expect(takeHandoff(sessionStorage, 'chat', { ownerId: 'u-ops' })?.text).toBe('/codex');

		// 2. StampBook dispatch
		app.$destroy();
		document.body.innerHTML = '';
		go.mockReset();
		const { default: StampBook } = await import('./StampBook.svelte');
		app = new StampBook({ target: document.body });
		await waitFor(() => q('[data-halo-stamp-dispatch="2"]'));
		q<HTMLButtonElement>('[data-halo-stamp-dispatch="2"]').click();
		await sleep();
		expect(go).toHaveBeenCalledWith('/?models=hermes-agent');
		expect(takeHandoff(sessionStorage, 'chat', { ownerId: 'u-ops' })?.text).toBe('/offiagy');

		// 3. Voyage follow-up dispatch from recent real voyage
		app.$destroy();
		document.body.innerHTML = '';
		go.mockReset();
		voyagesMod.voyages.set([
			{ id: 'v-9', agent: 'officlaude', at: now - 300, title: '重构路由缓存' } as any
		]);
		const { default: Voyage } = await import('./Voyage.svelte');
		app = new Voyage({
			target: document.body,
			props: { fleet: { tasks: [5, 2, 1], total: 8, today: [1, 0, 0], rank: 0, alloy: 6 }, alloy: 6 }
		});
		await waitFor(() => q('[data-halo-voyage-followup="v-9"]'));
		q<HTMLButtonElement>('[data-halo-voyage-followup="v-9"]').click();
		await sleep();
		expect(go).toHaveBeenCalledWith('/?models=hermes-agent');
		expect(takeHandoff(sessionStorage, 'chat', { ownerId: 'u-ops' })?.text).toContain('重构路由缓存');
		voyagesMod.voyages.set([]);

		// 4. Tower two-step nest rerun
		app.$destroy();
		document.body.innerHTML = '';
		nests.set([{ id: 'job-nest-1', name: '夜班巡检' }]);
		hermesApi.listHermesJobs.mockResolvedValue([{ id: 'job-nest-1', name: '夜班巡检', enabled: true, state: 'idle', last_status: 'error', last_error: 'timeout', last_run_at: '2027-01-02T01:00:00Z', deliver: '' }]);
		const { default: Tower } = await import('./Tower.svelte');
		app = new Tower({
			target: document.body,
			props: { fleet: { tasks: [5, 2, 1], total: 8, today: [1, 0, 0], rank: 0, alloy: 6 }, go: vi.fn() }
		});
		await waitFor(() => q('[data-halo-tower-rerun="job-nest-1"]'));
		q<HTMLButtonElement>('[data-halo-tower-rerun="job-nest-1"]').click();
		await waitFor(() => q('[data-halo-tower-rerun="job-nest-1"]')?.textContent?.includes('确认重跑'));
		expect(hermesApi.hermesJobAction).not.toHaveBeenCalled();
		q<HTMLButtonElement>('[data-halo-tower-rerun="job-nest-1"]').click();
		await waitFor(() => q('[data-halo-tower-nest-ok]'));
		expect(hermesApi.hermesJobAction).toHaveBeenCalledWith('tok', 'job-nest-1', 'run');
		// it stays a nest until the run went through, and is not sent off twice
		expect(q('[data-halo-tower-rerun="job-nest-1"]')?.textContent).toContain('到港');
		expect(q<HTMLButtonElement>('[data-halo-tower-rerun="job-nest-1"]').disabled).toBe(true);

		nests.set([]);
		portGo.set(null);
	});

	it('final 7 external workspace play bars expose direct jumps into 星港 我的眼光', async () => {
		const checkBar = async (mount: () => Promise<any>, selector: string) => {
			launchMod.launch.mockReset();
			app = await mount();
			await waitFor(() => q(selector));
			q<HTMLButtonElement>(selector).click();
			expect(launchMod.launch).toHaveBeenCalledWith('taste');
			app.$destroy();
			app = null;
			document.body.innerHTML = '';
		};

		await checkBar(async () => {
			const { default: BeaconRadar } = await import('./BeaconRadar.svelte');
			return new BeaconRadar({
				target: document.body,
				props: { beacons: [{ id: 'b1', label: '官网', state: 'lit', planetIdx: 0, url: 'https://example.com' }] as any }
			});
		}, '[data-halo-beacon-open-taste]');

		await checkBar(async () => {
			const { default: BlindPick } = await import('./BlindPick.svelte');
			return new BlindPick({
				target: document.body,
				props: {
					owner: 'u-ops',
					row: 'bp-1',
					end: 0,
					settled: true,
					shown: [
						{ slot: 0, value: 'img-banana', label: 'Nano Banana' },
						{ slot: 1, value: 'img-gpt', label: 'GPT Image' }
					]
				}
			});
		}, '[data-halo-blind-open-taste]');

		await checkBar(async () => {
			const { default: BlindVote } = await import('./BlindVote.svelte');
			return new BlindVote({
				target: document.body,
				props: {
					owner: 'u-ops',
					note: { pick: 's1', at: Date.now() } as any,
					ask: {
						id: 'ask-1',
						seats: [
							{ id: 's1', model: 'gpt-5', label: 'GPT-5' },
							{ id: 's2', model: 'claude-sonnet', label: 'Claude' }
						],
						turns: [{ seat: 's1', kind: 'answer' }, { seat: 's2', kind: 'answer' }]
					} as any
				}
			});
		}, '[data-halo-vote-open-taste]');

		await checkBar(async () => {
			const { default: DebateSide } = await import('./DebateSide.svelte');
			return new DebateSide({
				target: document.body,
				props: {
					owner: 'u-ops',
					chatId: 'c1',
					note: { before: 'pro', after: 'pro', at: Date.now() } as any,
					ask: {
						id: 'd-1',
						mode: 'debate',
						endedAt: Date.now(),
						seats: [
							{ id: 's1', label: '正方', role: '正方' },
							{ id: 's2', label: '反方', role: '反方' }
						],
						conclusion: { status: 'done', winner: 'pro' }
					} as any
				}
			});
		}, '[data-halo-side-open-taste]');

		await checkBar(async () => {
			const { default: IntelOfficer } = await import('./IntelOfficer.svelte');
			return new IntelOfficer({
				target: document.body,
				props: {
					runKey: 'io-1',
					chatId: 'c1',
					owner: '',
					picks: [{ url: 'https://example.com', title: '官方文档', tag: 'official' }],
					sources: [{ url: 'https://example.com', title: '官方文档' }],
					answerContent: '见 [1]。'
				}
			});
		}, '[data-halo-intel-open-taste]');

		await checkBar(async () => {
			const { default: SelectionVerifyBar } = await import('./SelectionVerifyBar.svelte');
			return new SelectionVerifyBar({
				target: document.body,
				props: {
					threadId: 'sv-1',
					quote: '原句',
					replyText: '核实无误。',
					isVerify: true,
					done: true,
					busy: false,
					owner: ''
				}
			});
		}, '[data-halo-sv-open-taste]');

		// VideoHunt answer screen
		launchMod.launch.mockReset();
		const fakePlayer = Object.assign(document.createElement('video'), {
			currentTime: 5,
			duration: 10,
			paused: true,
			seeking: false,
			play: vi.fn(async () => {}),
			pause: vi.fn()
		});
		const { default: VideoHunt } = await import('./VideoHunt.svelte');
		app = new VideoHunt({
			target: document.body,
			props: {
				owner: 'u-ops',
				player: fakePlayer as any,
				video: { fileId: 'vf-1', width: 1280, height: 720 } as any,
				task: {
					chatId: 'vt-1',
					round: 1,
					review: { findings: [{ at: 2, text: '字幕闪了一下', sure: true }] }
				} as any
			}
		});
		await sleep();
		fakePlayer.dispatchEvent(new Event('ended'));
		await waitFor(() => q('[data-halo-hunt-open-taste]'));
		q<HTMLButtonElement>('[data-halo-hunt-open-taste]').click();
		expect(launchMod.launch).toHaveBeenCalledWith('taste');
	});

	it('Arena supports custom questions, saves winning answer as note, continues in chat, adopts winner with undo, and opens from Taste', async () => {
		const { portGo } = await import('./ui');
		const go = vi.fn();
		portGo.set(go);

		// 1. Open Arena directly from Taste
		const { default: Taste } = await import('./Taste.svelte');
		app = new Taste({ target: document.body, props: { leave: vi.fn() } });
		await waitFor(() => q('[data-halo-taste-open-arena]'));
		q<HTMLButtonElement>('[data-halo-taste-open-arena]').click();
		await waitFor(() => q('[data-halo-arena]'));

		// 2. Switch to custom question mode and run a real blind duel
		q<HTMLButtonElement>('[data-halo-arena-mode="custom"]').click();
		await waitFor(() => q('[data-halo-arena-custom-input]'));
		const qBox = q<HTMLTextAreaElement>('[data-halo-arena-custom-input]');
		qBox.value = '比较 SQLite 与 DuckDB 在日志分析上的差异';
		qBox.dispatchEvent(new Event('input'));
		await sleep();

		openaiApi.generateOpenAIChatCompletion
			.mockResolvedValueOnce({ choices: [{ message: { content: 'SQLite 擅长 OLTP 点查，轻量可靠。' } }] })
			.mockResolvedValueOnce({ choices: [{ message: { content: 'DuckDB 是列存分析引擎，聚合查询极快。' } }] });

		q<HTMLButtonElement>('[data-halo-arena-fight]').click();
		await waitFor(() => q('[data-halo-arena-side="0"]') && q('[data-halo-arena-side="1"]'));

		// Judge side 0 as winner
		const pick0 = Array.from(document.querySelectorAll('[data-halo-arena] button')).find((b) =>
			b.textContent?.includes('甲答得好')
		) as HTMLButtonElement;
		pick0.click();
		await waitFor(() => q('[data-halo-arena-save-note]'));

		// Save winning answer as real note
		q<HTMLButtonElement>('[data-halo-arena-save-note]').click();
		await waitFor(() => q('[data-halo-arena-saved="n-101"]'));
		expect(notesApi.createNewNote).toHaveBeenCalledTimes(1);
		expect(notesApi.createNewNote.mock.calls[0][1].content).toContain('比较 SQLite 与 DuckDB');

		// Adopt winner as default & undo (if winner != current default)
		const adoptBtn = q<HTMLButtonElement>('[data-halo-arena-adopt-winner]');
		if (adoptBtn) {
			adoptBtn.click();
			await waitFor(() => q('[data-halo-arena-default-undo]'));
			expect(userSettings.saveUserSettingsPatch).toHaveBeenCalledTimes(1);
			q<HTMLButtonElement>('[data-halo-arena-default-undo]').click();
			await waitFor(() => userSettings.saveUserSettingsPatch.mock.calls.length === 2);
		}

		// Continue chat with winner
		q<HTMLButtonElement>('[data-halo-arena-continue]').click();
		await sleep();
		expect(go).toHaveBeenCalledWith(expect.stringMatching(/^\/\?models=/));
		const handed = takeHandoff(sessionStorage, 'chat', { ownerId: 'u-ops' });
		expect(handed?.text).toContain('SQLite 与 DuckDB');
		portGo.set(null);
	});

	it('Pipes maps real scheduled routes onto planets, highlights misaligned tile on hint, and undoes turns cleanly', async () => {
		const { default: Pipes } = await import('./Pipes.svelte');
		app = new Pipes({
			target: document.body,
			props: {
				routes: [
					{ id: 'r-morning', name: '早间巡检', on: true, late: true } as any,
					{ id: 'r-backup', name: '数据快照', on: true, late: false } as any
				],
				onBackToMap: vi.fn()
			}
		});
		await waitFor(() => q('[data-halo-pipe-route="r-morning"]'));
		expect(q('[data-halo-pipe-route="r-morning"]')?.textContent).toBe('早间巡检');

		// Pulse hint highlights one misaligned tile and decrements count
		q<HTMLButtonElement>('[data-halo-pipe-hint]').click();
		await waitFor(() => q('.board button.is-hint'));
		expect(q('[data-halo-pipe-hint]')?.textContent).toContain('(1)');

		// Click hinted cell, then undo step
		const hintedBtn = q<HTMLButtonElement>('.board button.is-hint');
		hintedBtn.click();
		await sleep();
		expect(q<HTMLButtonElement>('[data-halo-pipe-undo]').disabled).toBe(false);
		q<HTMLButtonElement>('[data-halo-pipe-undo]').click();
		await sleep();
		expect(q<HTMLButtonElement>('[data-halo-pipe-undo]').disabled).toBe(true);
	});

	it('Alchemy extracts cards from text/prompts and one-tap fills a near-secret missing card', async () => {
		const { cards: allCards, secrets: allSecrets } = await import('./alchemy-data');
		const saveMod = await import('./save');
		const s = baseSave();
		for (const c of allCards) s.n[`card.${c.id}`] = 1;
		s.n['card.first'] = 1;
		saveMod.save.set(s);

		const { default: Alchemy } = await import('./Alchemy.svelte');
		app = new Alchemy({ target: document.body, props: { use: vi.fn(), canReturn: false, images: [] } });
		await waitFor(() => q('[data-halo-alchemy-from-text]'));

		// 1. Extract cards from free-form text
		q<HTMLButtonElement>('[data-halo-alchemy-from-text]').click();
		await waitFor(() => q('[data-halo-alchemy-idea-input]'));
		const ideaInput = q<HTMLInputElement>('[data-halo-alchemy-idea-input]');
		ideaInput.value = '霓虹雨夜里的赛博猫武士与星尘';
		ideaInput.dispatchEvent(new Event('input'));
		await sleep();
		q<HTMLButtonElement>('[data-halo-alchemy-idea-go]').click();
		await waitFor(() => q('[data-halo-alchemy-idea-note]'));
		expect(q('[data-halo-alchemy-idea-note]')?.textContent).toContain('拆出');

		// 2. Put secret.need[:-1] cards to trigger one-tap fill-secret
		const secret = allSecrets[0];
		const dumpBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === '倒掉') as HTMLButtonElement;
		dumpBtn?.click();
		await sleep();
		for (const cardId of secret.need.slice(0, -1)) {
			const c = allCards.find((x) => x.id === cardId)!;
			const kindTab = Array.from(document.querySelectorAll('.kinds button')).find((b) =>
				b.textContent?.trim() === ({ who: '主角', place: '场景', style: '画风', light: '光线', color: '配色', magic: '神奇元素' } as Record<string, string>)[c.kind]
			) as HTMLButtonElement;
			kindTab?.click();
			await sleep();
			const cardBtn = Array.from(document.querySelectorAll('.hand button')).find((b) =>
				b.querySelector('b')?.textContent?.trim() === c.name
			) as HTMLButtonElement;
			cardBtn?.click();
			await sleep();
		}
		const missingId = secret.need[secret.need.length - 1];
		await waitFor(() => q(`[data-halo-alchemy-fill-secret="${missingId}"]`));
		q<HTMLButtonElement>(`[data-halo-alchemy-fill-secret="${missingId}"]`).click();
		await waitFor(() => !q(`[data-halo-alchemy-fill-secret="${missingId}"]`));
	});

	it('PortOpsSheet dispatches to auto (/auto) and video (/workspace/videos) workbenches', async () => {
		const onClose = vi.fn();
		const onOpen = vi.fn();
		const { default: PortOpsSheet } = await import('./PortOpsSheet.svelte');
		app = new PortOpsSheet({ target: document.body, props: { onClose, onOpen } });
		await waitFor(() => q('[data-halo-ops-target="video"]'));

		// Video workbench handoff
		q<HTMLButtonElement>('[data-halo-ops-target="video"]').click();
		await sleep();
		const input = q<HTMLTextAreaElement>('[data-halo-ops-input]');
		input.value = '霓虹雨夜慢镜头穿梭 5 秒';
		input.dispatchEvent(new Event('input'));
		await sleep();
		q<HTMLButtonElement>('[data-halo-ops-send]').click();
		await sleep();
		expect(onOpen).toHaveBeenCalledWith('/workspace/videos');
		expect(takeHandoff(sessionStorage, 'video', { ownerId: 'u-ops' })?.text).toBe('霓虹雨夜慢镜头穿梭 5 秒');

		// Auto-router handoff
		onOpen.mockReset();
		q<HTMLButtonElement>('[data-halo-ops-target="auto"]').click();
		await sleep();
		q<HTMLButtonElement>('[data-halo-ops-send]').click();
		await sleep();
		expect(onOpen).toHaveBeenCalledWith('/auto');
		expect(takeHandoff(sessionStorage, 'auto', { ownerId: 'u-ops' })?.text).toBe('霓虹雨夜慢镜头穿梭 5 秒');
	});

	it('TaskStrip steers an active Hermes run in place (and preserves input if the run already ended)', async () => {
		const stores = await import('$lib/stores');
		stores.hermesActiveRuns.set([
			{
				chat_id: 'chat-live-1',
				message_id: 'msg-live-1',
				run_id: 'r-steer-1',
				started_at: now - 30,
				steers: 0,
				title: '架构评审'
			} as any
		]);
		const { default: TaskStrip } = await import('./TaskStrip.svelte');
		app = new TaskStrip({
			target: document.body,
			props: { onOpen: vi.fn(), quiet: false, currentPlace: 'port' }
		});
		await waitFor(() => q('[data-halo-port-steer-toggle]'));
		q<HTMLButtonElement>('[data-halo-port-steer-toggle]').click();
		await waitFor(() => q('[data-halo-port-steer-input]'));

		const box = q<HTMLInputElement>('[data-halo-port-steer-input]');
		box.value = '优先看内存占用和回滚路径';
		box.dispatchEvent(new Event('input'));
		await sleep();
		q<HTMLButtonElement>('[data-halo-port-steer-send]').click();
		await waitFor(() => q('[data-halo-port-steer-ok]'));
		expect(hermesApi.steerHermesRun).toHaveBeenCalledWith(
			'tok',
			'chat-live-1',
			'msg-live-1',
			'r-steer-1',
			'优先看内存占用和回滚路径'
		);
		expect(q('[data-halo-port-steer-ok]')?.textContent).toContain('架构评审');

		// Error path: runEnded preserves typed text and displays actionable guidance
		hermesApi.steerHermesRun.mockRejectedValueOnce({ runEnded: true });
		box.value = '补最后一句';
		box.dispatchEvent(new Event('input'));
		await sleep();
		q<HTMLButtonElement>('[data-halo-port-steer-send]').click();
		await waitFor(() => q('[data-halo-port-steer-err]'));
		expect(q('[data-halo-port-steer-err]')?.textContent).toContain('跑完了');
		expect(box.value).toBe('补最后一句');
		stores.hermesActiveRuns.set([]);
	});

	it('Cargo shows recent execution history, archives job output as note, and resends output with two-step confirm', async () => {
		const healthyJob = {
			id: 'job-morning',
			name: '早间健康巡检',
			prompt: 'check',
			schedule_display: '每天 08:00',
			repeat: { interval_hours: 24 },
			deliver: 'telegram:9988',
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
		await waitFor(() => q('[data-halo-cargo-output="job-morning"]'));

		// Open output box -> loads executions + output
		q<HTMLButtonElement>('[data-halo-cargo-output="job-morning"]').click();
		await waitFor(() => q('[data-halo-cargo-execs="job-morning"]'));
		expect(q('[data-halo-cargo-execs="job-morning"]')?.textContent).toContain('成功');

		// Archive output as workspace note
		q<HTMLButtonElement>('[data-halo-cargo-output-note="job-morning"]').click();
		await waitFor(() => q('[data-halo-cargo-output-note-saved="n-101"]'));
		expect(notesApi.createNewNote).toHaveBeenCalledTimes(1);
		expect(notesApi.createNewNote.mock.calls[0][1].title).toContain('早间健康巡检');

		// Two-step external resend
		q<HTMLButtonElement>('[data-halo-cargo-output-resend="job-morning"]').click();
		await sleep();
		expect(hermesApi.resendJobOutput).not.toHaveBeenCalled();
		expect(q('[data-halo-cargo-output-resend="job-morning"]')?.textContent).toContain('确认重新推送');
		q<HTMLButtonElement>('[data-halo-cargo-output-resend="job-morning"]').click();
		await waitFor(() => q('[data-halo-cargo-resend-ok]'));
		expect(hermesApi.resendJobOutput).toHaveBeenCalledTimes(1);
	});

	it('Squad renders shop merge/bond hints and touch-accessible ? detail button', async () => {
		const { newGame } = await import('./squad-engine');
		const { keepRound } = await import('./save');
		const g = newGame(7);
		g.gold = 20;
		g.units = [
			{ id: 1, who: 1, star: 1, x: 0, y: 0 },
			{ id: 2, who: 1, star: 1, x: 0, y: -1 }
		];
		g.shop = [1, 10, 2, 3, 4];
		keepRound('squad', g);

		const { default: Squad } = await import('./Squad.svelte');
		app = new Squad({ target: document.body, props: {} });
		const findResume = () =>
			Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('接着打第')) as
				| HTMLButtonElement
				| undefined;
		await waitFor(findResume);
		findResume()!.click();
		await waitFor(() => q('[data-halo-squad-shop-hint="升2★"]'));
		expect(q('[data-halo-squad-shop-hint="亮开发"]')).toBeTruthy();

		// Tap touch ? button to inspect member skill without right-click
		q<HTMLButtonElement>('[data-halo-squad-shop-info="10"]').click();
		await waitFor(() => document.querySelector('.info b'));
		expect(document.querySelector('.info')?.textContent).toContain('开发');
		keepRound('squad', null);
	});

	it('DeckFight guards end-turn with unspent energy via two-step confirm and displays safe-guard status', async () => {
		const deckEngine = await import('./deck-engine');
		const run = deckEngine.setOut(baseSave(), { hero: 0, mate: '', heat: 0, mode: 'climb', day: '2027-01-02', seed: 7 });
		deckEngine.enter(run, deckEngine.waysOn(run)[0]);
		run.fight!.energy = 2;
		run.fight!.hand = [{ u: 7001, id: 'c-slash', up: false }];
		const incoming = deckEngine.threatAll(run);
		run.fight!.block = incoming + 2;

		const { default: DeckFight } = await import('./DeckFight.svelte');
		app = new DeckFight({ target: document.body, props: { run, keep: vi.fn(), fast: true } });
		await waitFor(() => q('[data-halo-deck-end]'));
		if (incoming > 0) {
			expect(q('[data-halo-deck-threat="safe"]')?.textContent).toContain('已全挡');
		}

		// First click arms confirm instead of ending turn immediately
		q<HTMLButtonElement>('[data-halo-deck-end]').click();
		await sleep();
		expect(run.fight?.phase).toBe('me');
		expect(q('[data-halo-deck-end]')?.textContent).toContain('确认结束');

		// Second click actually ends turn
		q<HTMLButtonElement>('[data-halo-deck-end]').click();
		await sleep();
		expect(run.fight?.phase).not.toBe('me');
	});

	it('Cargo opens quick-create form, validates inputs, and creates a real Hermes scheduled job in place', async () => {
		const { default: Cargo } = await import('./Cargo.svelte');
		app = new Cargo({
			target: document.body,
			props: { fleet: { tasks: [1, 1, 1], total: 3, today: [0, 0, 0], rank: 0, alloy: 9 }, leaveFor: vi.fn() }
		});
		await waitFor(() => q('[data-halo-cargo-new-open]'));
		q<HTMLButtonElement>('[data-halo-cargo-new-open]').click();
		await waitFor(() => q('[data-halo-cargo-new-form]'));

		// Empty submit shows validation error without calling API
		q<HTMLButtonElement>('[data-halo-cargo-new-submit]').click();
		await waitFor(() => q('[data-halo-cargo-new-err]'));
		expect(hermesApi.createHermesJob).not.toHaveBeenCalled();

		// Fill name + prompt and submit -> creates real job & reloads star map
		const nameEl = q<HTMLInputElement>('[data-halo-cargo-new-name]');
		nameEl.value = '每日磁盘检查';
		nameEl.dispatchEvent(new Event('input'));
		const promptEl = q<HTMLTextAreaElement>('[data-halo-cargo-new-prompt]');
		promptEl.value = '检查磁盘剩余空间是否大于 5GB';
		promptEl.dispatchEvent(new Event('input'));
		await sleep();

		q<HTMLButtonElement>('[data-halo-cargo-new-submit]').click();
		await waitFor(() => !q('[data-halo-cargo-new-form]'));
		expect(hermesApi.createHermesJob).toHaveBeenCalledWith('tok', {
			name: '每日磁盘检查',
			schedule: '0 9 * * *',
			prompt: '检查磁盘剩余空间是否大于 5GB',
			deliver: 'local'
		});
	});

	it('Defend shows one-tap fast merge button for mergeable towers and toggles auto-wave', async () => {
		const towerEngine = await import('./tower-engine');
		const setup = { mode: 'quick' as const, map: 0, seed: 5, pilot: 0, pilotLevel: 1, waves: 8, energy: 400, research: {} };
		const kept = towerEngine.start(setup);
		const spots: Array<[number, number]> = [];
		for (let y = 0; y < 10 && spots.length < 2; y++) {
			for (let x = 0; x < 10 && spots.length < 2; x++) {
				if (towerEngine.canStand(kept, x, y)) spots.push([x, y]);
			}
		}
		towerEngine.place(kept, 'cannon', spots[0][0], spots[0][1]);
		towerEngine.place(kept, 'cannon', spots[1][0], spots[1][1]);

		const { default: Defend } = await import('./Defend.svelte');
		app = new Defend({
			target: document.body,
			props: { setup, open: ['cannon', 'laser'], kept }
		});
		await waitFor(() => q('[data-halo-tower-merge-fast]'));
		expect(q('[data-halo-tower-merge-fast]')?.textContent).toContain('快合 (1)');
		q<HTMLButtonElement>('[data-halo-tower-merge-fast]').click();
		await sleep();
		expect(kept.towers).toHaveLength(1);
		expect(kept.towers[0].lv).toBe(2);

		// Toggle auto-wave switch
		const autoBtn = q<HTMLButtonElement>('[data-halo-tower-autowave]');
		expect(autoBtn.getAttribute('aria-pressed')).toBe('false');
		autoBtn.click();
		await sleep();
		expect(q<HTMLButtonElement>('[data-halo-tower-autowave]').getAttribute('aria-pressed')).toBe('true');
	});

	it('GateFight previews weakness break directly on Basic and Skill buttons', async () => {
		const { gateStage, sheetOf } = await import('./gate-data');
		const saveMod = await import('./save');
		const s = baseSave();
		s.pref['gt.auto'] = false;
		saveMod.save.set(s);

		const stage = gateStage(0, 0, 0);
		// Ensure the wave-1 enemy is weak to Claude's element (fire) and has 15 toughness (basic=weak, skill=break)
		const patchedStage = {
			...stage,
			waves: [stage.waves[0].map((f: any) => ({ ...f, weak: ['fire' as const], tough: 30 }))]
		};
		const { default: GateFight } = await import('./GateFight.svelte');
		app = new GateFight({
			target: document.body,
			props: {
				stage: patchedStage,
				seed: 7,
				team: [{ sheet: { ...sheetOf('claude', { level: 10, rise: 0 }, []), spd: 260, brk: 60 }, name: 'Claude' }]
			}
		});
		await waitFor(() => q('[data-halo-gate-break="skill"]'), 3000);
		expect(q('[data-halo-gate-weak="basic"]')?.textContent).toContain('克制');
		expect(q('[data-halo-gate-break="skill"]')?.textContent).toContain('可击破');
	});

	it('Diner renders the one-tap serve-all button inside active kitchen service', async () => {
		const { default: Diner } = await import('./Diner.svelte');
		app = new Diner({
			target: document.body,
			props: { fleet: { tasks: [1, 1, 1], total: 3, today: [0, 0, 0], rank: 0, alloy: 0 }, go: vi.fn() }
		});
		const openBtn = Array.from(document.querySelectorAll('button')).find((b) =>
			b.textContent?.includes('开门营业')
		) as HTMLButtonElement;
		openBtn.click();
		await waitFor(() => document.querySelector('.nights button'));
		(document.querySelector('.nights button') as HTMLButtonElement).click();
		await waitFor(() => q('[data-halo-diner-serve-all]'));
		expect(q('[data-halo-diner-serve-all]')?.textContent).toContain('一键齐上');
	});

	it('PortOpsSheet tracks Link Digest progress, cancels running jobs, and saves completed digest as a Note', async () => {
		const { default: PortOpsSheet } = await import('./PortOpsSheet.svelte');
		app = new PortOpsSheet({ target: document.body, props: { onClose: vi.fn(), onOpen: vi.fn() } });
		await waitFor(() => q('[data-halo-ops-input]'));

		const input = q<HTMLTextAreaElement>('[data-halo-ops-input]');
		input.value = '看看这篇 https://example.com/post';
		input.dispatchEvent(new Event('input'));
		await waitFor(() => q('[data-halo-ops-digest]'));

		q<HTMLButtonElement>('[data-halo-ops-digest]').click();
		await waitFor(() => q('[data-halo-ops-digest-refresh]'));

		// Manual refresh completes digest and shows preview + save-to-note
		linksApi.getLinkDigest.mockResolvedValueOnce({
			id: 'ld-1',
			url: 'https://example.com/post',
			title: 'SQLite 指南',
			source: 'Blog',
			author: 'Bob',
			status: 'done',
			text: '## 摘要\n- 使用 WAL 模式提升并发'
		});
		q<HTMLButtonElement>('[data-halo-ops-digest-refresh]').click();
		await waitFor(() => q('[data-halo-ops-digest-text]')?.textContent?.includes('使用 WAL 模式'));

		notesApi.createNewNote.mockResolvedValueOnce({ id: 'n-digest-1', title: '2027-01-02 链接要点：SQLite 指南' });
		q<HTMLButtonElement>('[data-halo-ops-digest-note]').click();
		await waitFor(() => q('[data-halo-ops-digest-note-saved="n-digest-1"]'));
		expect(notesApi.createNewNote).toHaveBeenCalledTimes(1);
		expect(notesApi.createNewNote.mock.calls[0][1].content).toContain('使用 WAL 模式');

		// Start a second digest and cancel it in place
		linksApi.startLinkDigest.mockResolvedValueOnce({
			id: 'ld-2',
			url: 'https://example.com/post',
			title: '第二篇',
			status: 'running',
			step: 'fetch'
		});
		q<HTMLButtonElement>('[data-halo-ops-digest]').click();
		await waitFor(() => q('[data-halo-ops-digest-cancel]'));
		q<HTMLButtonElement>('[data-halo-ops-digest-cancel]').click();
		await waitFor(() => q('[data-halo-ops-digest-started="ld-2"]')?.getAttribute('data-halo-ops-digest-status') === 'cancelled');
		expect(linksApi.cancelLinkDigest).toHaveBeenCalledWith('tok', 'ld-2');
	});

	it('Crew gateway tab shows platforms and errors, leaves plugins and skills to their own page, and enforces two-step platform switch', async () => {
		const { default: Crew } = await import('./Crew.svelte');
		app = new Crew({
			target: document.body,
			props: { fleet: { tasks: [1, 0, 0], total: 1, today: [0, 0, 0], rank: 0, alloy: 0 }, go: vi.fn(), leaveFor: vi.fn() }
		});
		await waitFor(() => Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === '网关'));
		const gwTab = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === '网关') as HTMLButtonElement;
		gwTab.click();
		await waitFor(() => q('[data-halo-crew-platform="telegram"]'));

		expect(q('[data-halo-crew-gw-errors]')?.textContent).toContain('poll timeout');
		expect(q('[data-halo-crew-extensions]')).toBeTruthy();

		// Platform toggle requires two-step confirmation
		q<HTMLButtonElement>('[data-halo-crew-platform-toggle="telegram"]').click();
		await sleep();
		expect(hermesApi.switchHermesGatewayPlatform).not.toHaveBeenCalled();
		expect(q('[data-halo-crew-platform-toggle="telegram"]')?.textContent).toContain('确认关闭');

		q<HTMLButtonElement>('[data-halo-crew-platform-toggle="telegram"]').click();
		await waitFor(() => q('[data-halo-crew-gw-note]')?.textContent?.includes('Telegram 已关闭'));
		expect(hermesApi.switchHermesGatewayPlatform).toHaveBeenCalledWith('tok', 'telegram', false);
		expect(hermesApi.switchHermesExtension).not.toHaveBeenCalled();
	});

	it('Stack highlights a smart hint tile and lets players favorite the last matched gallery image mid-game', async () => {
		const { default: Stack } = await import('./Stack.svelte');
		const tiles = [0, 0, 0, 1, 1, 1].map((kind, id) => ({ id, x: id * 2, y: 0, z: 0, kind, at: 'board' as const, seat: 0 }));
		const faces = [
			{
				url: '/api/v1/files/img-cat/content',
				color: '#ff9',
				label: '猫',
				image: {
					id: 'img-cat',
					url: '/api/v1/files/img-cat/content',
					prompt: '戴宇航员头盔的橘猫',
					model: 'gpt-image',
					size: '1024x1024',
					createdAt: Date.now(),
					favorite: false
				}
			},
			{ url: '/api/v1/files/img-dog/content', color: '#9cf', label: '狗' }
		];
		app = new Stack({
			target: document.body,
			props: { tiles, faces, level: 1, daily: false, onWin: vi.fn(), onAgain: vi.fn(), onLeave: vi.fn() }
		});
		await waitFor(() => q('[data-halo-stack-hint]'));

		// Hint highlights a recommended tile and decrements remaining count
		expect(q('[data-halo-stack-hint]')?.textContent).toContain('找一组 2');
		q<HTMLButtonElement>('[data-halo-stack-hint]').click();
		await waitFor(() => q('[data-halo-stack-hinted="1"]'));
		expect(q('[data-halo-stack-hint]')?.textContent).toContain('找一组 1');

		// Click first 3 matching tiles (kind 0) to trigger a 3-match and expose mid-game 刚消原画
		const tileButtons = Array.from(document.querySelectorAll('.stage .tile')) as HTMLButtonElement[];
		tileButtons[0].click();
		await sleep();
		tileButtons[1].click();
		await sleep();
		tileButtons[2].click();
		await waitFor(() => q('[data-halo-stack-last-art]'));

		q<HTMLButtonElement>('[data-halo-stack-last-art]').click();
		await waitFor(() => q('[data-halo-stack-art-sheet]'));
		expect(q('[data-halo-stack-art-sheet]')?.textContent).toContain('戴宇航员头盔的橘猫');

		q<HTMLButtonElement>('[data-halo-stack-art-fav]').click();
		await waitFor(() => studioApi.setGalleryFavorite.mock.calls.length === 1);
		expect(studioApi.setGalleryFavorite).toHaveBeenCalledWith('tok', 'img-cat', true);
	});

	it('Fly toggles auto-ult and triggers the active whole-map magnet pulse button', async () => {
		const { start } = await import('./voyage-engine');
		const setup = {
			mode: 'chapter' as const,
			chapter: 0,
			seed: 12,
			pilot: 0,
			pilotLevel: 3,
			modules: {},
			training: {},
			arsenal: ['bolt' as const],
			mutators: []
		};
		const initialRun = start(setup);
		initialRun.gems.push(
			{ x: 240, y: 0, kind: 'xp', val: 5, pull: 0 },
			{ x: -180, y: 60, kind: 'coin', val: 2, pull: 0 }
		);

		const { default: Fly } = await import('./Fly.svelte');
		app = new Fly({
			target: document.body,
			props: { setup, initialRun }
		});
		await waitFor(() => q('[data-halo-voyage-magnet]'));

		const autoBtn = q<HTMLButtonElement>('[data-halo-voyage-autoult]');
		expect(autoBtn.getAttribute('aria-pressed')).toBe('false');
		autoBtn.click();
		await sleep();
		expect(q<HTMLButtonElement>('[data-halo-voyage-autoult]').getAttribute('aria-pressed')).toBe('true');

		const magBtn = q<HTMLButtonElement>('[data-halo-voyage-magnet]');
		expect(magBtn.disabled).toBe(false);
		magBtn.click();
		await sleep();
		expect(initialRun.magnetCd).toBe(30);
		expect(initialRun.gems.every((g) => g.pull > 0)).toBe(true);
		expect(q<HTMLButtonElement>('[data-halo-voyage-magnet]').disabled).toBe(true);
		expect(q('[data-halo-voyage-magnet]')?.textContent).toContain('30s');
	});

	it('PortOpsSheet searches Obsidian vault notes, expands full content inline, and feeds it into dispatch', async () => {
		const { default: PortOpsSheet } = await import('./PortOpsSheet.svelte');
		app = new PortOpsSheet({ target: document.body, props: { onClose: vi.fn(), onOpen: vi.fn() } });
		await waitFor(() => q('[data-halo-ops-tab="lookup"]'));

		q<HTMLButtonElement>('[data-halo-ops-tab="lookup"]').click();
		await waitFor(() => q('[data-halo-ops-src="vault"]'));
		q<HTMLButtonElement>('[data-halo-ops-src="vault"]').click();
		await waitFor(() => q('[data-halo-ops-vault-hit="知识库/部署规范.md"]'));
		expect(vaultApi.searchVaultNotes).toHaveBeenCalledWith('tok', '', 8);

		// Expand full Obsidian note inline
		q<HTMLButtonElement>('[data-halo-ops-vault-read="知识库/部署规范.md"]').click();
		await waitFor(() => q('[data-halo-ops-vault-preview]')?.textContent?.includes('保留 DB 快照'));
		expect(vaultApi.getVaultNote).toHaveBeenCalledWith('tok', '知识库/部署规范.md');

		// Feed note content straight back to dispatch box
		q<HTMLButtonElement>('[data-halo-ops-vault-feed="知识库/部署规范.md"]').click();
		await waitFor(() => q('[data-halo-ops-pane="dispatch"]'));
		expect(q<HTMLTextAreaElement>('[data-halo-ops-input]').value).toContain('保留 DB 快照');
	});

	it('DayLog appends selected accomplishments directly to Obsidian journal and preserves selection on error', async () => {
		dayDoneApi.doneThings.mockResolvedValue([
			{ id: 'd-obs-1', title: '完成 Obsidian 联动', at: now - 300, minutes: 20, by: 'Claude', href: '/c/2' }
		]);
		const { default: DayLog } = await import('./DayLog.svelte');
		app = new DayLog({ target: document.body, props: { owner: 'u-ops' } });
		await waitFor(() => q('[data-halo-daylog-pick="all"]'));
		q<HTMLButtonElement>('[data-halo-daylog-pick="all"]').click();
		await sleep();

		// First attempt fails -> error shown, button stays enabled with selection intact
		vaultApi.addJournalEntry.mockRejectedValueOnce(new Error('磁盘只读'));
		q<HTMLButtonElement>('[data-halo-daylog-vault-journal]').click();
		await waitFor(() => q('.bad')?.textContent?.includes('磁盘只读'));
		expect(q<HTMLButtonElement>('[data-halo-daylog-vault-journal]').disabled).toBe(false);

		// Retry succeeds with deterministic idempotent key
		q<HTMLButtonElement>('[data-halo-daylog-vault-journal]').click();
		await waitFor(() => q('[data-halo-daylog-vault-saved]')?.textContent?.includes('日志/2027-01-02.md'));
		expect(vaultApi.addJournalEntry).toHaveBeenCalledTimes(2);
		expect(vaultApi.addJournalEntry.mock.calls[1][1].key).toContain('orbit-daylog:');
	});

	it('Crew gateway control room shows home PC status and switches decision model with one-tap undo', async () => {
		const { default: Crew } = await import('./Crew.svelte');
		app = new Crew({
			target: document.body,
			props: { fleet: { tasks: [1, 0, 0], total: 1, today: [0, 0, 0], rank: 0, alloy: 0 }, go: vi.fn(), leaveFor: vi.fn() }
		});
		await waitFor(() => Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === '网关'));
		(Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === '网关') as HTMLButtonElement).click();
		await waitFor(() => q('[data-halo-crew-pc="ready"]'));
		expect(q('[data-halo-crew-pc="ready"]')?.textContent).toContain('在线就绪');

		// Switch auxiliary decision model from gpt-5 to claude-sonnet
		const sel = q<HTMLSelectElement>('[data-halo-crew-decision-select]');
		const targetOpt = Array.from(sel.options).find((o) => o.value === 'claude-sonnet')!;
		Array.from(sel.options).forEach((o) => (o.selected = o === targetOpt));
		sel.value = 'claude-sonnet';
		sel.dispatchEvent(new Event('change'));
		await sleep();
		q<HTMLButtonElement>('[data-halo-crew-decision-apply]').click();
		await waitFor(() => q('[data-halo-crew-decision-undo]'));
		expect(decisionApi.setDecisionModel).toHaveBeenCalledWith('tok', 'claude-sonnet');

		// Undo restores previous model
		q<HTMLButtonElement>('[data-halo-crew-decision-undo]').click();
		await waitFor(() => q('[data-halo-crew-gw-note]')?.textContent?.includes('GPT-5'));
		expect(decisionApi.setDecisionModel).toHaveBeenLastCalledWith('tok', 'gpt-5');
	});

	it('Jigsaw toggles edge-only filter and lets players inspect & favorite artwork mid-puzzle', async () => {
		const { default: Jigsaw } = await import('./Jigsaw.svelte');
		app = new Jigsaw({
			target: document.body,
			props: {
				image: {
					id: 'img-jig-1',
					url: '/api/v1/files/img-jig-1/content',
					prompt: '云海上的蒸汽火车',
					model: 'gpt-image',
					size: '1024x1024',
					createdAt: Date.now(),
					favorite: false
				},
				count: 12,
				onDone: vi.fn(),
				onLeave: vi.fn()
			}
		});
		await waitFor(() => q('[data-halo-jigsaw-edge-only]'));

		const edgeBtn = q<HTMLButtonElement>('[data-halo-jigsaw-edge-only]');
		expect(edgeBtn.getAttribute('aria-pressed')).toBe('false');
		edgeBtn.click();
		await sleep();
		expect(q<HTMLButtonElement>('[data-halo-jigsaw-edge-only]').getAttribute('aria-pressed')).toBe('true');

		q<HTMLButtonElement>('[data-halo-jigsaw-art]').click();
		await waitFor(() => q('[data-halo-jigsaw-art-sheet]'));
		expect(q('[data-halo-jigsaw-art-sheet]')?.textContent).toContain('云海上的蒸汽火车');

		q<HTMLButtonElement>('[data-halo-jigsaw-art-fav]').click();
		await waitFor(() => q('[data-halo-jigsaw-fav]'));
		expect(studioApi.setGalleryFavorite).toHaveBeenCalledWith('tok', 'img-jig-1', true);
		expect(q('[data-halo-jigsaw-fav]')?.textContent).toContain('+25%');
	});

	it('DeckClimb claims all battle prizes in one tap and displays deck composition summary', async () => {
		const deckEngine = await import('./deck-engine');
		const run = deckEngine.setOut(baseSave() as any, { mode: 'climb', hero: 0, mate: 'halo', heat: 0, seed: 21 });
		run.snacks = [];
		run.room = { kind: 'prize', from: 'fight', gold: 35, relic: 'coin', snack: 'ramen', offers: [] };

		const { default: DeckClimb } = await import('./DeckClimb.svelte');
		app = new DeckClimb({ target: document.body, props: { run, keep: vi.fn(), fast: true } });
		await waitFor(() => q('[data-halo-deck-take-all]'));
		expect(q('[data-halo-deck-take-all]')?.textContent).toContain('一键全拿 (3)');

		q<HTMLButtonElement>('[data-halo-deck-take-all]').click();
		await waitFor(() => !q('[data-halo-deck-take-all]'));
		expect(run.relics).toContain('coin');
		expect(run.snacks).toContain('ramen');

		// Open deck modal and verify composition summary
		const deckBtn = Array.from(document.querySelectorAll('button')).find((b) =>
			b.textContent?.includes('我的牌')
		) as HTMLButtonElement;
		deckBtn.click();
		await waitFor(() => q('[data-halo-deck-mix]'));
		expect(q('[data-halo-deck-mix]')?.textContent).toContain('攻击');
		expect(q('[data-halo-deck-mix]')?.textContent).toContain('已升级');
	});
});
