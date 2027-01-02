import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { get, writable } from 'svelte/store';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');

const nav = vi.hoisted(() => ({
	goto: vi.fn(async () => {}),
	afterNavigate: vi.fn()
}));

vi.mock('$app/environment', () => ({ browser: true }));
vi.mock('$app/navigation', () => nav);
vi.mock('$app/stores', async () => {
	const { writable } = await import('svelte/store');
	return {
		page: writable({ url: new URL('http://localhost/') }),
		navigating: writable(null),
		updated: { subscribe: writable(false).subscribe }
	};
});

vi.mock('bits-ui', async () => {
	const { default: PassThrough } = await import('$lib/test-support/PassThrough.svelte');
	const group = {
		Root: PassThrough,
		Trigger: PassThrough,
		Content: PassThrough,
		Item: PassThrough,
		Separator: PassThrough,
		Sub: PassThrough,
		SubTrigger: PassThrough,
		SubContent: PassThrough,
		CheckboxItem: PassThrough,
		Value: PassThrough,
		Input: PassThrough,
		PrevButton: PassThrough,
		NextButton: PassThrough,
		Page: PassThrough
	};
	return {
		DropdownMenu: group,
		Select: group,
		Pagination: group,
		Switch: group
	};
});

vi.mock('lucide-svelte', async () => {
	const { default: PassThrough } = await import('$lib/test-support/PassThrough.svelte');
	return {
		Bookmark: PassThrough,
		Pin: PassThrough,
		PinOff: PassThrough,
		PencilLine: PassThrough,
		Copy: PassThrough,
		Archive: PassThrough,
		Share2: PassThrough,
		Download: PassThrough,
		Trash2: PassThrough,
		FolderInput: PassThrough,
		Check: PassThrough,
		MessageSquareWarning: PassThrough,
		Medal: PassThrough,
		Rocket: PassThrough
	};
});

vi.mock('$lib/apis/chats', () => ({
	getChatList: vi.fn(async () => [
		{ id: 'c1', title: '折叠屏优化讨论', updated_at: Math.floor(Date.now() / 1000), time_range: 'Today' }
	]),
	getChatListByAssistantId: vi.fn(async () => []),
	getAllTags: vi.fn(async () => []),
	getChatListBySearchText: vi.fn(async () => []),
	getPinnedChatList: vi.fn(async () => []),
	getArchivedChatList: vi.fn(async () => []),
	getArchivedChatCount: vi.fn(async () => 0),
	getBookmarkedChatList: vi.fn(async () => [])
}));

vi.mock('$lib/apis/folders', () => ({
	getFolders: vi.fn(async () => []),
	createNewFolder: vi.fn(async () => null)
}));

vi.mock('$lib/apis/channels', () => ({
	getChannels: vi.fn(async () => []),
	createNewChannel: vi.fn(async () => null)
}));

vi.mock('$lib/apis/discussions', () => ({ listDiscussions: vi.fn(async () => []) }));
vi.mock('$lib/apis/teams', () => ({ listTeams: vi.fn(async () => ({ teams: [] })) }));
vi.mock('$lib/apis/answers', () => ({ listAnswers: vi.fn(async () => []) }));
vi.mock('$lib/apis/auths', () => ({ userSignOut: vi.fn(async () => {}) }));
vi.mock('$lib/apis/hermes', () => ({
	getOfficialQuotas: vi.fn(async () => ({ fetched_at: 0, quotas: [] })),
	listHermesSessions: vi.fn(async () => []),
	listHermesRuns: vi.fn(async () => ({ runs: [], unread: [], background: [], work: [] }))
}));
vi.mock('$lib/services/models', () => ({
	MODELS_ERROR_TOAST_ID: 'models-error',
	describeModelsError: (err: unknown) => String(err),
	ensureModels: vi.fn(async () => [])
}));

const sleep = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));

let stores: any;
let chatsApi: any;
let chatKind: any;
let Sidebar: any;
let app: any = null;
let target: HTMLElement | null = null;

const setViewport = (width: number, height: number) => {
	(window as any).innerWidth = width;
	(window as any).innerHeight = height;
};

const mountSidebar = async ({
	width,
	height,
	isMobile = width < 768,
	role = 'admin',
	models = [] as any[],
	features = {} as Record<string, boolean>,
	permissions = undefined as any
}: {
	width: number;
	height: number;
	isMobile?: boolean;
	role?: string;
	models?: any[];
	features?: Record<string, boolean>;
	permissions?: any;
}) => {
	setViewport(width, height);
	stores.mobile.set(isMobile);
	stores.user.set({
		id: 'u1',
		name: 'Admin',
		email: 'admin@example.com',
		role,
		profile_image_url: '',
		...(permissions ? { permissions } : {})
	});
	stores.config.set({
		features: {
			enable_agent_teams: true,
			enable_image_generation: true,
			enable_channels: false,
			...features
		}
	});
	stores.models.set(models);
	stores.modelsStatus.set('ready');
	stores.chats.set(null);
	stores.pinnedChats.set([]);
	stores.selectedAssistantScene.set(null);
	stores.showOfficialQuotas.set(false);
	stores.showArchivedChats.set(false);
	stores.showTaskInbox.set(false);
	stores.showBookmarks.set(false);
	stores.showHermesSessions.set(false);
	stores.showCommandPalette.set(false);

	target = document.createElement('div');
	document.body.appendChild(target);
	app = new Sidebar({
		target,
		context: new Map([['i18n', writable({ t: (s: string) => s, language: 'zh-CN' })]])
	});
	await sleep(50);
	return target;
};

beforeAll(async () => {
	stores = await import('$lib/stores');
	chatsApi = await import('$lib/apis/chats');
	chatKind = await import('$lib/utils/chat-kind');
	Sidebar = (await import('./Sidebar.svelte')).default;
}, 120_000);

beforeEach(() => {
	localStorage.clear();
	(localStorage as any).token = 'test-token';
	nav.goto.mockReset();
	nav.afterNavigate.mockReset();
	chatKind.chatListKind.set(null);
	chatsApi.getChatList.mockClear();
	chatsApi.getPinnedChatList.mockResolvedValue([]);
});

afterEach(() => {
	app?.$destroy();
	app = null;
	target?.remove();
	target = null;
	document.body.innerHTML = '';
});

it('keeps the latest sidebar search when an older request finishes after it', async () => {
	const root = await mountSidebar({ width: 1440, height: 900 });
	const input = root.querySelector('#chat-search input') as HTMLInputElement;
	let finishOld: (rows: unknown[]) => void = () => {};
	chatsApi.getChatListBySearchText.mockImplementation((_token: string, query: string) =>
		query === '旧词' ? new Promise(resolve => { finishOld = resolve; }) : Promise.resolve([{ id: 'latest', title: '新结果' }]));
	const type = (value: string) => {
		input.value = value;
		input.dispatchEvent(new Event('input', { bubbles: true }));
	};
	type('旧词');
	await vi.waitFor(() => expect(chatsApi.getChatListBySearchText).toHaveBeenCalledWith('test-token', '旧词'));
	type('新词');
	await vi.waitFor(() => expect(root.textContent).toContain('新结果'));
	finishOld([{ id: 'stale', title: '过时结果' }]);
	await sleep();
	expect(root.textContent).toContain('新结果');
	expect(root.textContent).not.toContain('过时结果');
});

describe('Sidebar responsive layout (Fold6 / tablet / desktop)', () => {
	it('keeps the rail in a 640px Hub window even when the chat uses its mobile controls', async () => {
		const root = await mountSidebar({ width: 640, height: 835, isMobile: true });
		const sidebar = root.querySelector('#sidebar')!;
		expect(sidebar.getAttribute('data-sidebar-mode')).toBe('foldable-rail');
		expect(sidebar.getAttribute('data-state')).toBe('collapsed');
	});

	it('starts as compact foldable-rail on Fold6 portrait (771x835) and landscape (835x771) without overwriting desktop preference, and opens as overlay with sibling backdrop', async () => {
		localStorage.setItem('sidebar', 'true');
		const root = await mountSidebar({ width: 771, height: 835 });
		const sidebar = root.querySelector('#sidebar') as HTMLElement;
		expect(sidebar).toBeTruthy();

		// R1 height classes
		expect(sidebar.className).not.toContain('min-h-screen');
		expect(sidebar.className).toContain('max-h-[100dvh]');

		// Collapsed foldable-rail state
		expect(sidebar.getAttribute('data-state')).toBe('collapsed');
		expect(sidebar.getAttribute('data-sidebar-mode')).toBe('foldable-rail');
		expect(sidebar.getAttribute('data-rail-density')).toBe('compact');
		expect(sidebar.getAttribute('data-compact-expanded')).toBe('true');
		expect(get(stores.showSidebar)).toBe(false);
		expect(localStorage.getItem('sidebar')).toBe('true');

		// Collapsed rail deduplication: no standalone Archived Chats button, single library trigger
		expect(sidebar.querySelector('[aria-label="Archived Chats"]')).toBeFalsy();
		expect(sidebar.querySelector('[data-sidebar-library-trigger]')).toBeTruthy();

		// Click expand -> overlay + sibling backdrop (R3)
		const toggleBtn = sidebar.querySelector('#sidebar-collapse-button') as HTMLButtonElement;
		toggleBtn.click();
		await sleep(30);

		expect(sidebar.getAttribute('data-state')).toBe('overlay');
		expect(sidebar.className).toContain('w-[60px]');
		expect(localStorage.getItem('sidebar')).toBe('true');

		const backdrop = root.querySelector('[data-halo-sidebar-backdrop]') as HTMLElement | null;
		expect(backdrop).toBeTruthy();
		expect(sidebar.contains(backdrop!)).toBe(false);

		// mousedown alone must not dismiss: closing on mousedown removes the
		// backdrop before the click lands, so the tap would hit the page under it.
		backdrop!.dispatchEvent(new (window as any).Event('mousedown', { bubbles: true }));
		await sleep(30);
		expect(sidebar.getAttribute('data-state')).toBe('overlay');

		// Click backdrop -> collapses back to rail
		backdrop!.click();
		await sleep(30);
		expect(sidebar.getAttribute('data-state')).toBe('collapsed');
		expect(root.querySelector('[data-halo-sidebar-backdrop]')).toBeFalsy();

		// Re-open -> Escape closes overlay
		(sidebar.querySelector('#sidebar-collapse-button') as HTMLButtonElement).click();
		await sleep(30);
		expect(sidebar.getAttribute('data-state')).toBe('overlay');

		const esc = new (window as any).Event('keydown', { bubbles: true }) as any;
		esc.key = 'Escape';
		window.dispatchEvent(esc);
		await sleep(30);
		expect(sidebar.getAttribute('data-state')).toBe('collapsed');

		// Landscape Fold6 (835x771) stays foldable-rail + compact
		setViewport(835, 771);
		window.dispatchEvent(new Event('resize'));
		await sleep(30);
		expect(sidebar.getAttribute('data-sidebar-mode')).toBe('foldable-rail');
		expect(sidebar.getAttribute('data-rail-density')).toBe('compact');
	});

	it('ignores visualViewport shrink (on-screen keyboard) so the sidebar search box stays mounted', async () => {
		const root = await mountSidebar({ width: 1194, height: 834 });
		const sidebar = root.querySelector('#sidebar') as HTMLElement;
		expect(sidebar.getAttribute('data-sidebar-mode')).toBe('desktop');
		expect(sidebar.getAttribute('data-compact-expanded')).toBe('false');
		expect(root.querySelector('#chat-search')).toBeTruthy();

		const previous = (window as any).visualViewport;
		(window as any).visualViewport = {
			width: 1194,
			height: 420,
			addEventListener: () => {},
			removeEventListener: () => {}
		};
		try {
			window.dispatchEvent(new Event('resize'));
			await sleep(30);
			expect(sidebar.getAttribute('data-compact-expanded')).toBe('false');
			expect(sidebar.getAttribute('data-rail-density')).toBe('compact');
			expect(root.querySelector('#chat-search')).toBeTruthy();
		} finally {
			(window as any).visualViewport = previous;
		}
	});

	it('uses tight rail density on ultra-short foldable viewports (835x580)', async () => {
		const root = await mountSidebar({ width: 835, height: 580 });
		const sidebar = root.querySelector('#sidebar') as HTMLElement;
		expect(sidebar.getAttribute('data-sidebar-mode')).toBe('foldable-rail');
		expect(sidebar.getAttribute('data-rail-density')).toBe('tight');
		expect(sidebar.getAttribute('data-compact-expanded')).toBe('true');
	});

	it('renders compact expanded chrome on Fold6: inline primary actions, on-demand search, single-row footer, and collapsed Assistants by default', async () => {
		const root = await mountSidebar({
			width: 771,
			height: 835,
			models: [
				{ id: 'a1', name: '写作助手', base_model_id: 'gpt-4o', is_active: true, meta: {} },
				{ id: 'a2', name: '翻译助手', base_model_id: 'gpt-4o', is_active: true, meta: {} }
			]
		});
		const sidebar = root.querySelector('#sidebar') as HTMLElement;
		(sidebar.querySelector('#sidebar-collapse-button') as HTMLButtonElement).click();
		await sleep(40);

		expect(sidebar.getAttribute('data-state')).toBe('overlay');

		// Primary action row has both New Chat and the inline 协作 pill
		const primaryRow = sidebar.querySelector('[data-sidebar-primary-actions]') as HTMLElement;
		expect(primaryRow).toBeTruthy();
		expect(primaryRow.querySelector('#sidebar-new-chat-button')).toBeTruthy();
		expect(primaryRow.querySelector('[data-sidebar-teams-inline]')).toBeTruthy();
		expect(sidebar.querySelector('[data-sidebar-library-row]')?.getAttribute('data-dense')).toBe(
			'true'
		);

		// Search input hidden by default in compactExpanded; clicking toggle opens it
		expect(sidebar.querySelector('#chat-search')).toBeFalsy();
		const searchToggle = sidebar.querySelector('[data-sidebar-search-toggle]') as HTMLButtonElement;
		expect(searchToggle).toBeTruthy();
		searchToggle.click();
		await sleep(30);
		const searchInput = sidebar.querySelector('#chat-search input') as HTMLInputElement;
		expect(searchInput).toBeTruthy();

		// Escape inside empty search collapses search input without closing the foldable overlay
		const escInSearch = new (window as any).Event('keydown', { bubbles: true }) as any;
		escInSearch.key = 'Escape';
		searchInput.dispatchEvent(escInSearch);
		await sleep(30);
		expect(sidebar.querySelector('#chat-search')).toBeFalsy();
		expect(sidebar.getAttribute('data-state')).toBe('overlay');

		// Single-row footer contains both user trigger and inline official quotas pill
		const quotaBtn = sidebar.querySelector(
			'[data-halo-official-quotas-trigger="expanded"]'
		) as HTMLElement;
		expect(quotaBtn).toBeTruthy();
		expect(quotaBtn.classList.contains('halo-quota-trigger--inline')).toBe(true);
		expect(sidebar.textContent).toContain('Admin');

		// Assistants folder defaults collapsed when showAssistantSection is unset, with count badge
		const folderButtons = Array.from(sidebar.querySelectorAll('button[aria-expanded]')) as HTMLElement[];
		const assistantsBtn = folderButtons.find((btn) => btn.textContent?.includes('Assistants'));
		expect(assistantsBtn).toBeTruthy();
		expect(assistantsBtn!.getAttribute('aria-expanded')).toBe('false');
		expect(assistantsBtn!.querySelector('[data-folder-count]')?.textContent?.trim()).toBe('2');

		// R10: same-URL New Chat click closes foldable overlay
		(primaryRow.querySelector('#sidebar-new-chat-button') as HTMLElement).click();
		await sleep(30);
		expect(sidebar.getAttribute('data-state')).toBe('collapsed');
	});

	it('preserves full desktop behavior at 1440x900: comfortable rail, expanded by default, persistent search and localStorage preference', async () => {
		const root = await mountSidebar({ width: 1440, height: 900 });
		const sidebar = root.querySelector('#sidebar') as HTMLElement;

		expect(sidebar.getAttribute('data-sidebar-mode')).toBe('desktop');
		expect(sidebar.getAttribute('data-rail-density')).toBe('comfortable');
		expect(sidebar.getAttribute('data-compact-expanded')).toBe('false');
		expect(sidebar.getAttribute('data-state')).toBe('expanded');
		expect(sidebar.querySelector('#chat-search')).toBeTruthy();
		expect(sidebar.querySelector('[data-sidebar-search-toggle]')).toBeFalsy();

		// Collapsing on desktop persists localStorage.sidebar = 'false'
		(sidebar.querySelector('#sidebar-collapse-button') as HTMLButtonElement).click();
		await sleep(30);
		expect(sidebar.getAttribute('data-state')).toBe('collapsed');
		expect(localStorage.getItem('sidebar')).toBe('false');
	});

	it('R4 regression: toggling mobile store true -> false at 771x835 keeps foldable rail closed and preserves localStorage.sidebar', async () => {
		localStorage.setItem('sidebar', 'true');
		const root = await mountSidebar({ width: 771, height: 835, isMobile: true });
		const sidebar = root.querySelector('#sidebar') as HTMLElement;

		expect(get(stores.showSidebar)).toBe(false);
		expect(localStorage.getItem('sidebar')).toBe('true');

		// Unfolding from outer screen (mobile=true) to inner screen (mobile=false) at 771x835
		stores.mobile.set(false);
		await sleep(30);

		expect(get(stores.showSidebar)).toBe(false);
		expect(sidebar.getAttribute('data-state')).toBe('collapsed');
		expect(localStorage.getItem('sidebar')).toBe('true');
	});
});

const keysOf = (root: ParentNode, selector: string, attr: string) =>
	Array.from(root.querySelectorAll(selector)).map((el) => (el as HTMLElement).getAttribute(attr));

describe('Sidebar entries: 新对话 + 协作, the library (workbenches first), no /auto', () => {
	it('lays out the open sidebar: 协作 beside 新对话, the library in two rows: 精答 / 讨论 / 生图 / 视频 / 日志, then 助手 / 提示词 / 定时', async () => {
		const root = await mountSidebar({ width: 1440, height: 900 });
		const sidebar = root.querySelector('#sidebar') as HTMLElement;

		const primaryRow = sidebar.querySelector('[data-sidebar-primary-actions]') as HTMLElement;
		const teams = primaryRow.querySelector('[data-sidebar-teams-inline]') as HTMLAnchorElement;
		expect(teams.getAttribute('href')).toBe('/teams');
		expect(teams.textContent).toContain('协作');

		const row = sidebar.querySelector('[data-sidebar-library-row]') as HTMLElement;
		expect(keysOf(row, '[data-sidebar-library]', 'data-sidebar-library')).toEqual([
			'answer',
			'discuss',
			'studio',
			'video',
			'journal',
			'assistants',
			'prompts',
			'schedules', 'files', 'toolbox'
		]);
		// equal columns, two rows: the workbenches, then what is kept for reuse
		expect(row.getAttribute('style')).toContain('repeat(5, minmax(0, 1fr))');
		const href = (key: string) =>
			row.querySelector(`[data-sidebar-library="${key}"]`)?.getAttribute('href');
		expect(href('answer')).toBe('/answer');
		expect(href('discuss')).toBe('/discuss');
		expect(href('studio')).toBe('/workspace/images?tab=workbench');
		expect(href('video')).toBe('/workspace/videos');
		expect(
			Array.from(row.querySelectorAll('[data-sidebar-library-label]')).map((el) =>
				el.textContent?.trim()
			)
		).toEqual(['精答', '讨论', '生图', '视频', '日志', '助手', '提示词', '定时', '文件', '工具']);
		expect(href('files')).toBe('/workspace/files');
		expect(sidebar.querySelector('[data-sidebar-global]')).toBeTruthy();

		// nothing leads to /auto
		expect(sidebar.querySelector('a[href^="/auto"]')).toBeFalsy();
		expect(sidebar.querySelector('[data-sidebar-modes]')).toBeFalsy();
	});

	it('lays out the rail: 新对话, 搜索, divider, 协作, 资料库 (a menu of nine), 历史, 运行中', async () => {
		const root = await mountSidebar({ width: 1440, height: 900 });
		const sidebar = root.querySelector('#sidebar') as HTMLElement;
		(sidebar.querySelector('#sidebar-collapse-button') as HTMLButtonElement).click();
		await sleep(30);
		expect(sidebar.getAttribute('data-state')).toBe('collapsed');

		const order = Array.from(
			sidebar.querySelectorAll(
				'#sidebar-new-chat-button, [data-sidebar-command-palette], .halo-rail-divider, [data-sidebar-teams], [data-sidebar-library-trigger], button[aria-label="Chat History"], [data-halo-task-inbox-rail], [data-halo-hermes-runs-rail]'
			)
		).map((el: any) =>
			el.id === 'sidebar-new-chat-button'
				? 'new'
				: el.hasAttribute('data-sidebar-command-palette')
					? 'search'
					: el.classList.contains('halo-rail-divider')
						? 'divider'
						: el.hasAttribute('data-sidebar-teams')
							? 'teams'
							: el.hasAttribute('data-sidebar-library-trigger')
								? 'library'
								: el.getAttribute('aria-label') === 'Chat History'
									? 'history'
									: 'running'
		);
		expect(order).toEqual(['new', 'search', 'divider', 'teams', 'library', 'history', 'running']);
		expect(sidebar.querySelector('a[href^="/auto"]')).toBeFalsy();

		(sidebar.querySelector('[data-sidebar-library-trigger]') as HTMLButtonElement).click();
		await sleep(30);
		const popover = document.querySelector('[data-sidebar-library-popover]') as HTMLElement;
		expect(popover).toBeTruthy();
		expect(popover.getAttribute('aria-label')).toBe('资料库');
		expect(keysOf(popover, '[data-sidebar-library]', 'data-sidebar-library')).toEqual([
			'answer',
			'discuss',
			'studio',
			'video',
			'journal',
			'assistants',
			'prompts',
			'schedules', 'files', 'toolbox'
		]);
	});

	it('gives 新对话 the whole row without 协作, and follows what the account may open', async () => {
		const root = await mountSidebar({
			width: 1440,
			height: 900,
			role: 'user',
			features: { enable_agent_teams: false },
			permissions: { workspace: {}, features: { image_generation: false } }
		});
		const sidebar = root.querySelector('#sidebar') as HTMLElement;
		const primaryRow = sidebar.querySelector('[data-sidebar-primary-actions]') as HTMLElement;
		expect(primaryRow.querySelector('[data-sidebar-teams]')).toBeFalsy();
		expect(primaryRow.querySelector('#sidebar-new-chat-button')?.className).toContain('flex-1');
		expect(
			keysOf(sidebar, '[data-sidebar-library-row] [data-sidebar-library]', 'data-sidebar-library')
		).toEqual(['answer', 'discuss', 'files', 'toolbox']);
		// no 协作 chip either
		expect(keysOf(sidebar, '[data-sidebar-kind-chip]', 'data-sidebar-kind-chip')).toEqual([
			'all',
			'answer',
			'discuss'
		]);
	});

	it('shows 协作 and 视频 to a member once their models hold Hermes', async () => {
		const root = await mountSidebar({
			width: 1440,
			height: 900,
			role: 'user',
			features: { enable_agent_teams: true },
			permissions: { workspace: {}, features: { image_generation: false } },
			models: [{ id: 'hermes.hermes-agent', name: 'Hermes', original_id: 'hermes-agent' }]
		});
		const sidebar = root.querySelector('#sidebar') as HTMLElement;
		expect(sidebar.querySelector('[data-sidebar-primary-actions] [data-sidebar-teams]')).toBeTruthy();
		expect(
			keysOf(sidebar, '[data-sidebar-library-row] [data-sidebar-library]', 'data-sidebar-library')
		// 定时 too: a member sees their own 协作定时 there
		).toEqual(['answer', 'discuss', 'video', 'schedules', 'files', 'toolbox']);
	});
});

describe('Sidebar history filter (全部 · 精答 · 讨论 · 协作 · 生图 · 视频)', () => {
	const chip = (root: ParentNode, key: string) =>
		root.querySelector(`[data-sidebar-kind-chip="${key}"]`) as HTMLButtonElement;
	const lastListCall = () => chatsApi.getChatList.mock.calls.at(-1);

	it('asks the server for one kind across folders and pinned chats, and back to everything', async () => {
		chatsApi.getPinnedChatList.mockResolvedValue([
			{ id: 'p1', title: '置顶的对话', updated_at: 1, time_range: 'Today' }
		]);
		const root = await mountSidebar({ width: 1440, height: 900 });
		const sidebar = root.querySelector('#sidebar') as HTMLElement;

		expect(keysOf(sidebar, '[data-sidebar-kind-chip]', 'data-sidebar-kind-chip')).toEqual([
			'all',
			'answer',
			'discuss',
			'team',
			'image',
			'video'
		]);
		expect(chip(sidebar, 'all').getAttribute('aria-pressed')).toBe('true');
		expect(lastListCall()).toEqual(['test-token', 1, { includeFolders: true, kind: null }]);
		expect(sidebar.textContent).toContain('Chat Folders');
		expect(sidebar.textContent).toContain('置顶的对话');

		chatsApi.getChatList.mockClear();
		chatsApi.getChatList.mockResolvedValueOnce([
			{
				id: 'a1',
				title: '精答过的问题',
				kind: 'answer_dispatch',
				updated_at: 1,
				time_range: 'Today'
			}
		]);
		chip(sidebar, 'answer').click();
		await sleep(40);

		expect(lastListCall()).toEqual(['test-token', 1, { includeFolders: true, kind: 'answer' }]);
		expect(chip(sidebar, 'answer').getAttribute('aria-pressed')).toBe('true');
		expect(chip(sidebar, 'all').getAttribute('aria-pressed')).toBe('false');
		expect(get(chatKind.chatListKind)).toBe('answer');
		// a flat list, like search results: no folders or pinned sections
		expect(sidebar.textContent).not.toContain('Chat Folders');
		expect(sidebar.textContent).not.toContain('置顶的对话');
		expect(sidebar.textContent).toContain('精答过的问题');

		// a refresh of the list (new chat, rename, socket event) keeps the filter
		stores.chatListRefreshRevision.update((n: number) => n + 1);
		await sleep(40);
		expect(lastListCall()).toEqual(['test-token', 1, { includeFolders: true, kind: 'answer' }]);

		chip(sidebar, 'all').click();
		await sleep(40);
		expect(lastListCall()).toEqual(['test-token', 1, { includeFolders: true, kind: null }]);
		expect(sidebar.textContent).toContain('Chat Folders');
	});

	it('says how a kind shows up when there is none yet', async () => {
		const root = await mountSidebar({ width: 1440, height: 900 });
		const sidebar = root.querySelector('#sidebar') as HTMLElement;
		chatsApi.getChatList.mockResolvedValueOnce([]);
		chip(sidebar, 'discuss').click();
		await sleep(40);
		expect(sidebar.querySelector('[data-sidebar-kind-empty]')?.textContent?.trim()).toBe(
			'还没有讨论对话。在输入框的「方式」里选讨论就会出现在这里'
		);
	});

	it('steps aside for a search and comes back with the same filter', async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		try {
			const root = await mountSidebar({ width: 1440, height: 900 });
			const sidebar = root.querySelector('#sidebar') as HTMLElement;
			chip(sidebar, 'image').click();
			await sleep(40);
			expect(lastListCall()?.[2]).toEqual({ includeFolders: true, kind: 'image' });

			const input = sidebar.querySelector('#chat-search input') as HTMLInputElement;
			input.value = '海报';
			input.dispatchEvent(new (window as any).Event('input', { bubbles: true }));
			await sleep(40);
			expect(sidebar.querySelector('[data-sidebar-kind-filter]')).toBeFalsy();
			vi.advanceTimersByTime(1100);
			await sleep(40);
			expect(chatsApi.getChatListBySearchText).toHaveBeenCalledWith('test-token', '海报');

			chatsApi.getChatList.mockClear();
			input.value = '';
			input.dispatchEvent(new (window as any).Event('input', { bubbles: true }));
			await sleep(40);
			expect(chip(sidebar, 'image').getAttribute('aria-pressed')).toBe('true');
			expect(lastListCall()?.[2]).toEqual({ includeFolders: true, kind: 'image' });
		} finally {
			vi.useRealTimers();
		}
	});
});

describe('Sidebar active chat marker and text status badges', () => {
	const defaultChatRows = () => [
		{ id: 'c1', title: '折叠屏优化讨论', updated_at: Math.floor(Date.now() / 1000), time_range: 'Today' }
	];

	it('marks only the active chat with aria-current="page" and follows chatId changes', async () => {
		const now = Math.floor(Date.now() / 1000);
		chatsApi.getChatList.mockResolvedValue([
			{ id: 'c-active-1', title: '会话一', updated_at: now, time_range: 'Today' },
			{ id: 'c-active-2', title: '会话二', updated_at: now - 10, time_range: 'Today' }
		]);
		stores.chatId.set('c-active-1');
		const root = await mountSidebar({ width: 1440, height: 900 });
		try {
			const links = () =>
				Array.from(root.querySelectorAll('#sidebar a.chat-item-link')) as HTMLAnchorElement[];
			const currentLinks = () =>
				links().filter((el) => el.getAttribute('aria-current') === 'page');

			expect(currentLinks().map((el) => el.getAttribute('href'))).toEqual(['/c/c-active-1']);

			stores.chatId.set('c-active-2');
			await sleep(30);
			expect(currentLinks().map((el) => el.getAttribute('href'))).toEqual(['/c/c-active-2']);
		} finally {
			stores.chatId.set('');
			chatsApi.getChatList.mockImplementation(async () => defaultChatRows());
		}
	});

	it('renders fixed text status badges and prioritizes approval over running on the same chat', async () => {
		const { teamChatStates } = await import('$lib/components/teams/live');
		const now = Math.floor(Date.now() / 1000);
		chatsApi.getChatList.mockResolvedValue([
			{ id: 'c-approval', title: '审批并运行会话', updated_at: now, time_range: 'Today' },
			{ id: 'c-running', title: '运行中会话', updated_at: now - 1, time_range: 'Today' },
			{ id: 'c-attention', title: '协作待处理会话', updated_at: now - 2, time_range: 'Today' },
			{ id: 'c-review', title: '协作待批会话', updated_at: now - 3, time_range: 'Today' },
			{ id: 'c-team-run', title: '协作进行中会话', updated_at: now - 4, time_range: 'Today' },
			{ id: 'c-unread', title: '未读完成会话', updated_at: now - 5, time_range: 'Today' }
		]);

		const root = await mountSidebar({ width: 1440, height: 900 });
		try {
			// Apply live status stores after mount so TeamsBadge's initial empty listTeams poll doesn't wipe them
			// c-approval is BOTH awaiting approval and active/running -> must show only 待批
			stores.hermesActiveRuns.set([
				{ run_id: 'r-1', chat_id: 'c-approval', awaiting_approval: true },
				{ run_id: 'r-2', chat_id: 'c-running', awaiting_approval: false }
			]);
			stores.activeChatIds.set(new Set(['c-approval', 'c-running']));
			teamChatStates.set(
				new Map([
					['c-attention', 'attention'],
					['c-review', 'review'],
					['c-team-run', 'running']
				])
			);
			stores.hermesUnreadChatIds.set(new Set(['c-unread']));
			await sleep(30);

			const rowOf = (id: string) =>
				root.querySelector(`#sidebar a.chat-item-link[href="/c/${id}"]`) as HTMLElement;

			const approvalStates = Array.from(rowOf('c-approval').querySelectorAll('[data-halo-chat-state]'));
			expect(approvalStates).toHaveLength(1);
			expect(approvalStates[0].getAttribute('data-halo-chat-state')).toBe('approval');
			expect(approvalStates[0].textContent?.trim()).toBe('待批');

			const runningBadge = rowOf('c-running').querySelector('[data-halo-chat-state="running"]');
			expect(runningBadge?.textContent?.trim()).toBe('运行中');

			const attentionBadge = rowOf('c-attention').querySelector('[data-halo-chat-state="team-attention"]');
			expect(attentionBadge?.textContent?.trim()).toBe('待处理');

			const reviewBadge = rowOf('c-review').querySelector('[data-halo-chat-state="team-review"]');
			expect(reviewBadge?.textContent?.trim()).toBe('待批');

			const teamRunBadge = rowOf('c-team-run').querySelector('[data-halo-chat-state="team-running"]');
			expect(teamRunBadge?.textContent?.trim()).toBe('协作中');

			const unreadBadge = rowOf('c-unread').querySelector('[data-halo-chat-state="unread"]');
			expect(unreadBadge?.textContent?.trim()).toBe('未读');
		} finally {
			stores.hermesActiveRuns.set([]);
			stores.activeChatIds.set(new Set());
			teamChatStates.set(new Map());
			stores.hermesUnreadChatIds.set(new Set());
			chatsApi.getChatList.mockImplementation(async () => defaultChatRows());
		}
	});
});
