// ⌘K palette: opens on the store, lists places and recent chats, searches chats on the server,
// keyboard picks and opens; a search hit opens at its message; 收藏 flips its store.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');

const nav = vi.hoisted(() => ({ goto: vi.fn(async () => {}) }));
vi.mock('$app/navigation', () => nav);
const chatsApi = vi.hoisted(() => ({
	getChatListBySearchText: vi.fn(),
	getChatList: vi.fn(async () => [] as any[])
}));
vi.mock('$lib/apis/chats', () => chatsApi);
const hermesApi = vi.hoisted(() => ({
	searchHermesSessionPage: vi.fn(async () => ({ sessions: [] as Array<{ id: string; source: string; title: string; preview: string; message_count: number; imported: boolean }>, unavailable: [] as string[] })),
	importHermesSession: vi.fn()
}));
vi.mock('$lib/apis/hermes', () => hermesApi);
const workspaceApi = vi.hoisted(() => ({
	getVideoPage: vi.fn(async () => ({ items: [] as { id: string; name: string; chatTitle: string }[] })),
	searchNotes: vi.fn(async () => ({ items: [] as { id: string; title: string; content: string }[] }))
}));
vi.mock('$lib/apis/video-studio', () => ({ getVideoPage: workspaceApi.getVideoPage }));
vi.mock('$lib/apis/notes', () => ({ searchNotes: workspaceApi.searchNotes }));
const bookmarksApi = vi.hoisted(() => ({ getBookmarks: vi.fn(async () => [] as any[]), searchBookmarks: vi.fn(async () => [] as { id: string; chat_id: string; message_id: string; chat_title: string }[]) }));
vi.mock('$lib/apis/bookmarks', () => bookmarksApi);

vi.mock('$lib/apis/personal',()=>({
	searchWork: async (q: string) => q === '日程'
		? ['projects', 'prompt', 'chat', 'pages'].map(kind => ({ kind, title: '日程', id: 'a b' }))
		: [],
	library:async(q:string)=>({items:q==='报告'?[{id:'file123',name:'报告.pdf'}]:[]})}));
vi.mock('$lib/apis/teams',()=>({listTeams:async()=>({teams:[]})}));
vi.mock('$lib/apis/image-studio',()=>({getImageStudioItemPage:async()=>({items:[]})}));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (check: () => boolean, ms = 10000) => {
	const end = Date.now() + ms;
	while (!check()) {
		if (Date.now() > end) throw new Error(`timed out; text: ${document.body.textContent?.slice(0, 300)}`);
		await sleep(20);
	}
};

let stores: any;
let chatKind: any;
let Palette: any;
let app: any;
let target: any;

beforeAll(async () => {
	stores = await import('$lib/stores');
	chatKind = await import('$lib/utils/chat-kind');
	Palette = (await import('./CommandPalette.svelte')).default;
}, 120_000);

beforeEach(async () => {
	nav.goto.mockReset();
	chatsApi.getChatListBySearchText.mockReset();
	chatsApi.getChatListBySearchText.mockResolvedValue([]);
	chatsApi.getChatList.mockReset();
	chatsApi.getChatList.mockResolvedValue([]);
	hermesApi.searchHermesSessionPage.mockReset();
	hermesApi.searchHermesSessionPage.mockResolvedValue({ sessions: [], unavailable: [] });
	hermesApi.importHermesSession.mockReset();
	workspaceApi.getVideoPage.mockResolvedValue({ items: [] });
	workspaceApi.searchNotes.mockResolvedValue({ items: [] });
	bookmarksApi.searchBookmarks.mockResolvedValue([]);
	bookmarksApi.getBookmarks.mockReset();
	bookmarksApi.getBookmarks.mockResolvedValue([]);
	stores.bookmarksState.set('some');
	chatKind.chatListKind.set(null);
	(globalThis as any).localStorage.token = 'tok';
	stores.config.set({ features: { enable_agent_teams: true, enable_image_generation: true } });
	stores.user.set({ id: 'u1', role: 'admin' });
	stores.chats.set([
		{ id: 'c1', title: '部署 HaloWebUI', kind: null },
		{ id: 'd1', title: '选数据库', kind: 'discuss' }
	]);
	stores.models.set([{ id: 'openai.gpt-chat', name: 'gpt-chat' }]);
	stores.showBookmarks.set(false);
	stores.showTaskInbox.set(false);
	stores.pendingMessageReveal.set(null);
	const { writable } = await import('svelte/store');
	target = document.createElement('div');
	document.body.appendChild(target);
	app = new Palette({ target, context: new Map([['i18n', writable({ t: (s: string) => s })]]) });
	stores.showCommandPalette.set(true);
	await until(() => !!target.querySelector('[data-command-palette-input]'));
});

afterEach(() => {
	chatKind.chatListKind.set(null);
	stores.showCommandPalette.set(false);
	app?.$destroy();
	target?.remove();
	app = null;
});

const input = () => target.querySelector('[data-command-palette-input]') as any;
const type = async (text: string) => {
	input().value = text;
	input().dispatchEvent(new (window as any).Event('input'));
	await sleep(10);
};
const key = async (k: string) => {
	// domino has no KeyboardEvent: a plain event carrying the key, as TeamLead's test does
	const event = new (window as any).Event('keydown', { bubbles: true }) as any;
	event.key = k;
	input().dispatchEvent(event);
	await sleep(20);
};
const ids = () =>
	Array.from(target.querySelectorAll('[data-command-palette-item]')).map((el: any) =>
		el.getAttribute('data-command-palette-item')
	);

it('opens an owned file by id and keeps its search term', async()=>{
	await type('报告');
	await until(()=>ids().includes('file:file123'));
	target.querySelector('[data-command-palette-item="file:file123"]').click();
	await until(()=>nav.goto.mock.calls.length>0);
	expect(nav.goto).toHaveBeenCalledWith('/workspace/files?q='+encodeURIComponent('报告')+'&item=file123');
});

it('opens the selected finished video, note or saved reply from the same query', async () => {
	workspaceApi.getVideoPage.mockResolvedValue({ items: [{ id: 'v1', chatTitle: '项目成片', name: 'clip.mp4' }] });
	workspaceApi.searchNotes.mockResolvedValue({ items: [{ id: 'n1', title: '项目笔记', content: '项目正文' }] });
	bookmarksApi.searchBookmarks.mockResolvedValue([{ id: 'b1', chat_id: 'c1', message_id: 'm1', chat_title: '项目对话' }]);
	for (const [id, href] of [['video:v1', '/workspace/videos?tab=library&item=v1'], ['note:n1', '/workspace/notes?item=n1'], ['bookmark:b1', '/c/c1']]) {
		stores.showCommandPalette.set(true);
		await until(() => !!input());
		await type('项目');
		const row = () => target.querySelector(`[data-command-palette-item="${id}"]`);
		await until(() => !!row());
		row().click();
		await until(() => nav.goto.mock.calls.some((call: unknown[]) => call[0] === href));
	}
	expect((await import('svelte/store')).get(stores.pendingMessageReveal)).toEqual({ chatId: 'c1', messageId: 'm1' });
});

describe('CommandPalette', () => {
	it('lists the places and recent chats, and Enter opens the one picked', async () => {
		expect(ids().slice(0, 9)).toEqual([
			'go:new',
			'go:teams',
			'go:answer',
			'go:discuss',
			'go:studio',
			'go:video',
			'go:journal',
			'go:assistants',
			'go:prompts'
		]);
		expect(ids()).not.toContain('go:auto');
		expect(ids()).toContain('chat:d1');
		await key('ArrowUp'); // wraps to the last item: the oldest recent chat
		await key('Enter');
		expect(nav.goto).toHaveBeenCalledWith('/discuss/d1');
		expect(target.querySelectorAll('[data-command-palette]').length).toBe(0);
	});

	it('searches chats on the server and opens a hit at its message', async () => {
		chatsApi.getChatListBySearchText.mockResolvedValue([
			{ id: 'c7', title: '价格对比', snippet: '…gpt 的价格…', message_id: 'm9', kind: null, archived: true }
		]);
		await type('gpt');
		await until(() => ids().includes('chat:c7'));
		expect(chatsApi.getChatListBySearchText).toHaveBeenCalledWith('tok', 'gpt', 1);
		expect(ids()).toEqual(['chat:c7', 'model:openai.gpt-chat']);
		await key('Enter');
		expect(stores.pendingMessageReveal ? (await import('svelte/store')).get(stores.pendingMessageReveal) : null).toEqual({
			chatId: 'c7',
			messageId: 'm9'
		});
		expect(nav.goto).toHaveBeenCalledWith('/c/c7');
	});

	it('starts a chat on a model, and opens 收藏 without leaving the page', async () => {
		chatsApi.getChatListBySearchText.mockResolvedValue([]);
		await type('gpt-chat');
		await until(() => ids().includes('model:openai.gpt-chat') && chatsApi.getChatListBySearchText.mock.calls.length > 0);
		(target.querySelector('[data-command-palette-item="model:openai.gpt-chat"]') as any).click();
		await sleep(20);
		expect(nav.goto).toHaveBeenCalledWith('/?models=openai.gpt-chat');

		stores.showCommandPalette.set(true);
		await until(() => !!target.querySelector('[data-command-palette-input]'));
		await type('收藏');
		await key('Enter');
		const { get } = await import('svelte/store');
		expect(get(stores.showBookmarks)).toBe(true);
	});

	it('closes on Escape', async () => {
		await key('Escape');
		expect(target.querySelectorAll('[data-command-palette]').length).toBe(0);
	});

	it('cancels a pending search when closed or destroyed', async () => {
		await type('收藏');
		await key('Escape');
		await sleep(250);
		expect(chatsApi.getChatListBySearchText).not.toHaveBeenCalled();
		stores.showCommandPalette.set(true);
		await until(() => !!target.querySelector('[data-command-palette-input]'));
		await type('另一条查询');
		app.$destroy();
		app = null;
		await sleep(250);
		expect(chatsApi.getChatListBySearchText).not.toHaveBeenCalled();
	});

	it('ignores an old search response after closing and reopening', async () => {
		let finish: (value: any) => void = () => {};
		chatsApi.getChatListBySearchText.mockImplementationOnce(() => new Promise((resolve) => finish = resolve));
		await type('旧查询');
		await until(() => chatsApi.getChatListBySearchText.mock.calls.length > 0);
		await key('Escape');
		stores.showCommandPalette.set(true);
		await until(() => !!target.querySelector('[data-command-palette-input]'));
		finish([{ id: 'stale', title: '旧查询结果' }]);
		await sleep(30);
		expect(ids()).not.toContain('chat:stale');
		expect(ids()).toContain('chat:c1');
	});

	it('finds unimported Telegram/QQ sessions, labels source, and imports on click', async () => {
		chatsApi.getChatListBySearchText.mockResolvedValue([]);
		hermesApi.searchHermesSessionPage.mockResolvedValue({ unavailable: [], sessions: [
			{
				id: '20261120_100000_abcd',
				source: 'telegram',
				title: '折叠屏体验清单',
				preview: '先测 X Fold6 外屏',
				message_count: 8,
				imported: false
			}
		] });
		hermesApi.importHermesSession.mockResolvedValue({
			chat_id: '20261120_100000_abcd',
			title: '折叠屏体验清单',
			created: true,
			imported_turns: 4
		});
		await type('折叠屏');
		await until(() => ids().includes('remote:20261120_100000_abcd'));
		expect(hermesApi.searchHermesSessionPage).toHaveBeenCalledWith('tok', '折叠屏', {
			limit: 6,
			includeImported: false
		});
		const row = target.querySelector('[data-command-palette-item="remote:20261120_100000_abcd"]') as any;
		expect(row.querySelector('[data-command-palette-source="telegram"]').textContent.trim()).toBe('Telegram');
		row.click();
		await until(() => nav.goto.mock.calls.length > 0);
		expect(hermesApi.importHermesSession).toHaveBeenCalledWith('tok', '20261120_100000_abcd');
		expect(nav.goto).toHaveBeenCalledWith('/c/20261120_100000_abcd');
	});

	it('opens Task Inbox from the palette without leaving the page', async () => {
		await type('任务收件箱');
		await key('Enter');
		const { get } = await import('svelte/store');
		expect(get(stores.showTaskInbox)).toBe(true);
	});

	it('opens the 生图 and 精答 workbenches from the palette, also by their old names', async () => {
		await type('图库');
		expect(ids()[0]).toBe('go:studio');
		await key('Enter');
		expect(nav.goto).toHaveBeenCalledWith('/workspace/images?tab=workbench');

		stores.showCommandPalette.set(true);
		await until(() => !!target.querySelector('[data-command-palette-input]'));
		await type('精答记录');
		await key('Enter');
		expect(nav.goto).toHaveBeenCalledWith('/answer');
	});

	const reopen = async () => {
		stores.showCommandPalette.set(false);
		await sleep(10);
		stores.showCommandPalette.set(true);
		await until(() => !!target.querySelector('[data-command-palette-input]'));
	};

	it('lists all the recent chats while the sidebar shows one kind only', async () => {
		chatKind.chatListKind.set('answer');
		stores.chats.set([{ id: 'a1', title: '精答过的问题', kind: 'answer_dispatch' }]);
		chatsApi.getChatList.mockResolvedValue([
			{ id: 'c1', title: '部署 HaloWebUI', kind: null },
			{ id: 'a1', title: '精答过的问题', kind: 'answer_dispatch' },
			{ id: 'v1', title: '做个片头', kind: 'video' }
		]);
		await reopen();
		await until(() => ids().includes('chat:v1'));
		expect(chatsApi.getChatList).toHaveBeenCalledWith('tok', 1, { kind: null });
		expect(ids().filter((id) => id.startsWith('chat:'))).toEqual(['chat:c1', 'chat:a1', 'chat:v1']);

		// without a filter the sidebar's own list is the recent one: nothing asked
		chatKind.chatListKind.set(null);
		chatsApi.getChatList.mockClear();
		await reopen();
		expect(ids()).toContain('chat:a1');
		expect(ids()).not.toContain('chat:v1');
		expect(chatsApi.getChatList).not.toHaveBeenCalled();
	});

	it('lists 收藏 only with something kept, asking when it opens if unknown', async () => {
		stores.bookmarksState.set('none');
		await reopen();
		expect(ids()).not.toContain('go:bookmarks');
		expect(bookmarksApi.getBookmarks).not.toHaveBeenCalled();

		stores.bookmarksState.set('unknown');
		bookmarksApi.getBookmarks.mockResolvedValue([{ id: 'b1' }]);
		await reopen();
		await until(() => ids().includes('go:bookmarks'));
		expect(bookmarksApi.getBookmarks).toHaveBeenCalledWith('tok');
	});
});

it('shows a ready source before a slow one finishes, then retries only the failed source', async () => {
	let fail!: (reason: Error) => void;
	hermesApi.searchHermesSessionPage.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
	chatsApi.getChatListBySearchText.mockResolvedValue([{ id: 'quick', title: 'quick' }]);
	await type('xyz');
	await until(() => ids().includes('chat:quick'));
	expect(target.textContent).toContain('其他端会话搜索中');
	fail(new Error('offline'));
	await until(() => !!target.querySelector('[data-search-retry="hermes"]'));
	expect(ids()).toContain('chat:quick');
	target.querySelector('[data-search-retry="hermes"]').click();
	await until(() => !target.querySelector('[role="status"]'));
	expect(hermesApi.searchHermesSessionPage).toHaveBeenCalledTimes(2);
	expect(chatsApi.getChatListBySearchText).toHaveBeenCalledTimes(1);
});

it('reports failed chat search, not loading or no results, until retry really returns empty', async () => {
	chatsApi.getChatListBySearchText.mockRejectedValueOnce(new Error('offline'));
	await type('xyz_zzz');
	await until(() => !!target.querySelector('[data-search-retry="chats"]'));
	expect(target.textContent).not.toContain('没有找到');
	expect(target.textContent).not.toContain('搜索中');
	target.querySelector('[data-search-retry="chats"]').click();
	await until(() => target.textContent.includes('没有找到'));
	expect(hermesApi.searchHermesSessionPage).toHaveBeenCalledTimes(1);
});

it('retains Telegram hits when QQ is unavailable and can recover without redoing chat search', async () => {
	hermesApi.searchHermesSessionPage.mockResolvedValueOnce({
		unavailable: ['qqbot'],
		sessions: [{ id: 'tg', source: 'telegram', title: 'match', preview: 'a', message_count: 1, imported: false }]
	});
	await type('match');
	await until(() => ids().includes('remote:tg') && !!target.querySelector('[data-search-retry="hermes"]'));
	expect(target.textContent).toContain('QQ 暂不可用');
	expect(target.textContent).not.toContain('没有找到');
	target.querySelector('[data-search-retry="hermes"]').click();
	await until(() => !target.querySelector('[data-search-retry="hermes"]') && target.textContent.includes('没有找到'));
	expect(chatsApi.getChatListBySearchText).toHaveBeenCalledTimes(1);
});

it('opens the matching project, prompt or draft with permission-aware prompt destination', async () => {
	for (const [kind, expected] of [
		['projects', '/workspace/files?tab=projects&folder=a%20b'],
		['prompt', '/workspace/prompts/edit?id=a%20b'],
		['chat', '/workspace/files?tab=chat&entry=a%20b'],
		['pages', '/workspace/files?tab=pages&page=a%20b']
	]) {
		stores.showCommandPalette.set(true);
		await until(() => !!input());
		await type('日程');
		const row = () => target.querySelector(`[data-command-palette-item="work:${kind}:a b"]`);
		await until(() => !!row());
		row().click();
		expect(nav.goto).toHaveBeenCalledWith(expected);
	}

	stores.user.set({ id: 'u2', role: 'user', permissions: {} });
	stores.chatId.set('A');
	const { get } = await import('svelte/store');
	let chatIdAtGoto: string | null = null;
	nav.goto.mockImplementationOnce(async () => {
		chatIdAtGoto = get(stores.chatId);
	});
	stores.showCommandPalette.set(true);
	await until(() => !!input());
	await type('日程');
	const promptRow = () => target.querySelector('[data-command-palette-item="work:prompt:a b"]');
	await until(() => !!promptRow());
	promptRow().click();
	await until(() => nav.goto.mock.calls.some((call: unknown[]) => call[0] === '/?usePrompt=a%20b'));
	expect(chatIdAtGoto).toBe('');
	expect(get(stores.chatId)).toBe('');
});

it('shows an empty selected scope even if an unrelated source failed', async () => {
	chatsApi.getChatListBySearchText.mockRejectedValueOnce(new Error('offline'));
	await type('unmatched');
	await until(() => !!target.querySelector('[data-search-retry="chats"]'));
	const tab = Array.from(target.querySelectorAll('button') as NodeListOf<HTMLButtonElement>)
		.find(b => b.textContent === '项目、提示词与草稿')!;
	tab.click();
	await until(() => target.textContent.includes('没有找到'));
	expect(target.querySelector('[data-search-retry="chats"]')).toBeFalsy();
	await type('');
	await type('报告');
	await until(() => ids().includes('file:file123'));
});

const scopeButton = (label: string) => Array.from(target.querySelectorAll('button') as NodeListOf<HTMLButtonElement>)
	.find(b => b.textContent?.trim() === label)!;

it('chooses a scope before typing and only fetches missing sources when broadened', async () => {
	scopeButton('文件').click();
	await type('报告');
	await until(() => ids().includes('file:file123'));
	expect(chatsApi.getChatListBySearchText).not.toHaveBeenCalled();
	expect(hermesApi.searchHermesSessionPage).not.toHaveBeenCalled();
	scopeButton('全部').click();
	await until(() => !!chatsApi.getChatListBySearchText.mock.calls.length);
	expect(ids()).toContain('file:file123');
});

it('expands all loaded chats, preserves results on failure and deduplicates the next page', async () => {
	chatsApi.getChatListBySearchText
		.mockResolvedValueOnce(Array.from({ length: 60 }, (_, i) => ({ id: 'hit' + i, title: '匹配' + i })))
		.mockRejectedValueOnce(new Error('offline'))
		.mockResolvedValueOnce([{ id: 'hit59', title: '匹配59' }, { id: 'last', title: '最后', message_id: 'msg' }]);
	await type('匹配');
	await until(() => ids().includes('chat:hit7'));
	expect(ids()).not.toContain('chat:hit8');
	scopeButton('查看更多对话（已加载 60 条）').click();
	await until(() => ids().includes('chat:hit59'));
	scopeButton('加载更多对话').click();
	await until(() => !!scopeButton('加载失败，重试'));
	expect(ids()).toContain('chat:hit59');
	scopeButton('加载失败，重试').click();
	await until(() => ids().includes('chat:last'));
	expect(ids()).toHaveLength(61);
	expect(chatsApi.getChatListBySearchText.mock.calls.map(call => call[2])).toEqual([1, 2, 2]);
	target.querySelector('[data-command-palette-item="chat:last"]').click();
	expect((await import('svelte/store')).get(stores.pendingMessageReveal)).toEqual({ chatId: 'last', messageId: 'msg' });
});

it('abandons navigation when an import finishes after closing', async () => {
	hermesApi.searchHermesSessionPage.mockResolvedValueOnce({
		unavailable: [], sessions: [{ id: 'tg', source: 'telegram', title: 'match', preview: 'a', message_count: 1, imported: false }]
	});
	let complete!: (result: unknown) => void;
	hermesApi.importHermesSession.mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
	await type('match');
	await until(() => ids().includes('remote:tg'));
	target.querySelector('[data-command-palette-item="remote:tg"]').click();
	await key('Escape');
	complete({ chat_id: 'tg' });
	await sleep(10);
	expect(nav.goto).not.toHaveBeenCalled();
});
