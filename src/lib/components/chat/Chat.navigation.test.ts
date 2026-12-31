import { readFileSync } from 'node:fs';
import { parse, preprocess } from 'svelte/compiler';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';
import { beforeAll, describe, expect, it, vi } from 'vitest';

// Exercise Chat's navigation with the API, stores and browser replaced. The
// observable boundary is the displayed history / route and the IDs sent to APIs.
let sourceOf: (name: string) => string;
beforeAll(async () => {
	const filename = process.env.HALO_CHAT_COMPONENT_SOURCE ?? 'src/lib/components/chat/Chat.svelte';
	const { code } = await preprocess(readFileSync(filename, 'utf8'), vitePreprocess(), { filename });
	const declarations = parse(code).instance!.content.body.flatMap(
		(node: any) => node.declarations ?? []
	);
	sourceOf = (name) => {
		const node = declarations.find((node: any) => node.id.name === name);
		if (!node) throw new Error(`Missing Chat declaration: ${name}`);
		return code.slice(node.init.start, node.init.end);
	};
});

const fixture = (overrides: Record<string, any> = {}) => {
	const state: Record<string, any> = {
		chatIdProp: 'target',
		$chatId: 'target',
		activeChatLoadToken: 0,
		composerStateSyncReady: false,
		webSearchSelectionSyncReady: false,
		localStorage: { token: 'test-only' },
		document: { getElementById: () => null },
		console: { error: vi.fn() },
		$temporaryChatEnabled: false,
		$settings: {},
		$selectedAssistantScene: null,
		$page: { url: new URL('https://halo.example/c/target'), state: {} },
		window: { location: new URL('https://halo.example/c/target') },
		$models: [{ id: 'model' }],
		modelsMap: new Map(),
		history: { messages: {}, currentId: null },
		chat: null,
		persistedChatSnapshot: null,
		$i18n: { t: (text: string) => text },
		toast: { error: vi.fn() },
		goto: vi.fn(async () => undefined),
		tick: vi.fn(async () => undefined),
		getChatById: vi.fn(),
		getChatContextById: vi.fn(async () => ({ tags: [], task_ids: [] })),
		loadChat: vi.fn(async () => null),
		initNewChat: vi.fn(async () => undefined),
		getPreferredDefaultWebSearchMode: () => 'off',
		composerStatePersister: { cancel: vi.fn(), schedule: vi.fn(), markPersisted: vi.fn() },
		buildComposerStatePayload: () => ({ web_search_mode: 'off' }),
		persistChatSessionState: vi.fn(),
		composerStorage: { readInput: () => null, readSession: () => null },
		liveChatSync: { requestMissed: vi.fn() },
		clearingChatIdForNewChat: false,
		messageQueue: [],
		showControls: { set: vi.fn() },
		showCallOverlay: { set: vi.fn() },
		showLiveVoice: { set: vi.fn() },
		showOverview: { set: vi.fn() },
		showArtifacts: { set: vi.fn() },
		getTemporaryChatNavigationPath: () => '/',
		syncTemporaryChatState: () => ({ enabled: false }),
		takeLandingPrompt: () => null,
		getUserSettings: vi.fn(async () => null),
		get: () => ({}),
		settings: { set: vi.fn() },
		applyUserSettingsSnapshot: vi.fn(),
		takeChatImageHandoff: vi.fn(),
		cloudDraftOpenKey: '',
		cloudDraft: { close: vi.fn(), clear: vi.fn(), flush: vi.fn() },
		...overrides
	};
	state.chatId = {
		set: vi.fn((id: string) => {
			state.$chatId = id;
		})
	};
	state.chatTitle = { set: vi.fn() };
	state.selectedAssistantScene = { set: vi.fn() };
	state.expandedSelectionThreadId = { set: vi.fn() };
	state.droppedSelectionThreads = new Map();
	const noops: Record<string, any> = {};
	const context = new Proxy(state, {
		has: (target, key) => typeof key === 'string' && (key in target || !(key in globalThis)),
		get: (target, key) =>
			typeof key === 'string'
				? key in target
					? target[key]
					: (noops[key] ??= vi.fn())
				: undefined,
		set: (target, key, value) => {
			target[key as string] = value;
			return true;
		}
	});
	const build = (name: string) =>
		new Function('context', `with (context) { return ${sourceOf(name)}; }`)(context);
	return { state, build };
};

const history = {
	currentId: 'answer',
	messages: {
		question: {
			id: 'question',
			role: 'user',
			content: 'Question',
			parentId: null,
			childrenIds: ['answer']
		},
		answer: {
			id: 'answer',
			role: 'assistant',
			content: 'Existing answer / team conclusion',
			parentId: 'question',
			childrenIds: [],
			done: true
		}
	}
};

describe('opening a chat from another mode', () => {
	it('keeps the opened chat when an earlier new-chat initialization resumes', async () => {
		const { state, build } = fixture({ chatIdProp: '', $chatId: '' });
		state.getChatById.mockResolvedValue({
			id: 'target',
			chat: { title: 'Existing', models: ['model'], history }
		});
		state.loadChat = build('loadChat');
		const reset = build('initNewChat')();
		state.chatIdProp = 'target';
		build('requestChatLoad')('target');
		await reset;
		await vi.waitFor(() => expect(state.loading).toBe(false));
		expect(state.history).toEqual(history);
		expect(state.$chatId).toBe('target');
		expect(state.chat?.id).toBe('target');
	});

	it('imports a Telegram / QQ conversation opened by its link before showing it', async () => {
		const sid = '20261206_203339_a2435e94';
		const imported = { id: sid, chat: { title: 'Telegram', models: ['model'], history } };
		const { state, build } = fixture({
			chatIdProp: sid,
			$chatId: sid,
			isHermesSessionId: (id: string) => id === sid,
			resolveHermesSessionChat: vi.fn(async () => ({ chat: imported, imported: true })),
			getChatList: vi.fn(async () => [{ id: sid }]),
			$currentChatPage: 1,
			chats: { set: vi.fn() }
		});
		state.getChatById.mockResolvedValue(null);
		state.loadChat = build('loadChat');
		build('requestChatLoad')(sid);
		await vi.waitFor(() => expect(state.loading).toBe(false));
		expect(state.resolveHermesSessionChat).toHaveBeenCalledWith('test-only', sid, null);
		expect(state.history).toEqual(history);
		expect(state.chat?.id).toBe(sid);
		await vi.waitFor(() => expect(state.chats.set).toHaveBeenCalledWith([{ id: sid }]));
		expect(state.goto).not.toHaveBeenCalledWith('/');
	});

	it.each(['navigation', 'unmount', 'new chat'])(
		'discards new-chat settings that arrive after %s',
		async (change) => {
			let finish!: (value: any) => void;
			const { state, build } = fixture({
				chatIdProp: '',
				$chatId: '',
				getUserSettings: vi.fn(() => new Promise((resolve) => (finish = resolve)))
			});
			const reset = build('initNewChat')();
			await vi.waitFor(() => expect(state.getUserSettings).toHaveBeenCalledTimes(1));
			if (change === 'navigation') state.chatIdProp = state.$chatId = 'target';
			else state.activeChatLoadToken++;
			state.history = structuredClone(history);
			state.composerStateSyncReady = false;
			finish({ ui: { models: ['old-model'] } });
			await reset;
			expect(state.history).toEqual(history);
			expect(state.composerStateSyncReady).toBe(false);
			expect(state.applyUserSettingsSnapshot).not.toHaveBeenCalled();
			expect(state.takeChatImageHandoff).not.toHaveBeenCalled();
		}
	);

	it.each(['answerDesk', 'team'])(
		'loads the existing %s history before allowing composer saves',
		async (kind) => {
			const { state, build } = fixture();
			state.getChatById.mockResolvedValue({
				id: 'target',
				chat: {
					title: 'Existing',
					models: ['model'],
					history,
					...(kind === 'answerDesk' ? { answerDesk: { messageId: 'answer' } } : {})
				}
			});
			state.loadChat = build('loadChat');
			build('requestChatLoad')('target');
			await vi.waitFor(() => expect(state.composerStateSyncReady).toBe(true));
			expect(state.history).toEqual(history);
			expect(state.$chatId).toBe('target');
			expect(state.goto).not.toHaveBeenCalled();
			expect(state.console.error).not.toHaveBeenCalled();
		}
	);

	it.each(['missing', 'exception'])(
		'clears the failed chat on %s and returns to an initialized home',
		async (failure) => {
			const { state, build } = fixture({ composerStateSyncReady: true });
			if (failure === 'exception')
				state.loadChat.mockRejectedValue(new Error('invalid saved history'));
			build('requestChatLoad')('target');
			await vi.waitFor(() => expect(state.goto).toHaveBeenCalledWith('/'));
			expect(state.$chatId).toBe('');
			expect(state.composerStateSyncReady).toBe(false);
			expect(state.composerStatePersister.schedule).not.toHaveBeenCalled();
			expect(state.composerStatePersister.cancel).toHaveBeenCalledWith('target');
			expect(state.toast.error).toHaveBeenCalledTimes(1);
		}
	);

	it('does not clear a newer chat when an old request fails', async () => {
		let finish!: (value: null) => void;
		const { state, build } = fixture({
			loadChat: vi.fn(
				() =>
					new Promise((resolve) => {
						finish = resolve;
					})
			)
		});
		build('requestChatLoad')('target');
		state.activeChatLoadToken++;
		state.chatIdProp = state.$chatId = 'newer';
		finish(null);
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(state.$chatId).toBe('newer');
		expect(state.goto).not.toHaveBeenCalled();
	});

	it('does not save a composer for a chat that was never loaded', () => {
		const { state, build } = fixture({ composerStateSyncReady: true });
		build('persistChatComposerState')();
		expect(state.composerStatePersister.schedule).not.toHaveBeenCalled();
		state.chat = { id: 'target' };
		build('persistChatComposerState')();
		expect(state.composerStatePersister.schedule).toHaveBeenCalledWith('target', {
			web_search_mode: 'off'
		});
	});

	it.each(['route', 'store', 'unmount'])(
		'ignores a queued new-chat reset after %s changes',
		async (change) => {
			let finish!: () => void;
			const { state, build } = fixture({
				chatIdProp: '',
				$chatId: '',
				tick: () =>
					new Promise<void>((resolve) => {
						finish = resolve;
					})
			});
			const reset = build('onChatIdCleared')('');
			if (change === 'route') state.chatIdProp = 'target';
			if (change === 'store') state.$chatId = 'target';
			if (change === 'unmount') state.activeChatLoadToken++;
			finish();
			await reset;
			expect(state.initNewChat).not.toHaveBeenCalled();
		}
	);

	it.each(['route', 'load', 'unmount', 'url'])(
		'ignores a queued fresh-chat initialization after %s changes',
		async (change) => {
			let finish!: () => void;
			const url = new URL('https://halo.example/?fresh-chat=true');
			const { state, build } = fixture({
				chatIdProp: '',
				$page: { url },
				tick: () => new Promise<void>((resolve) => (finish = resolve))
			});
			const reset = build('initializeFreshChat')(url.toString());
			if (change === 'route') state.chatIdProp = 'target';
			else if (change === 'url') state.$page.url = new URL('https://halo.example/teams');
			else state.activeChatLoadToken++;
			finish();
			await reset;
			expect(state.initNewChat).not.toHaveBeenCalled();
		}
	);

	it('initializes a fresh chat while the requested home page is still active', async () => {
		const url = new URL('https://halo.example/?fresh-chat=true');
		const { state, build } = fixture({ chatIdProp: '', $page: { url } });
		await build('initializeFreshChat')(url.toString());
		expect(state.initNewChat).toHaveBeenCalledWith({ fresh: true });
	});

	it('closes and flushes cloud draft without clearing it when switching chats or opening a new chat', async () => {
		const { state, build } = fixture({
			prompt: '未发送的长草稿',
			cloudDraftOpenKey: '0:old:u1',
			sessionStorage: { getItem: () => null, removeItem: vi.fn(), setItem: vi.fn() }
		});
		state.getChatById.mockResolvedValue({
			id: 'target',
			chat: { title: 'Existing', models: ['model'], history }
		});
		state.loadChat = build('loadChat');
		build('requestChatLoad')('target');
		expect(state.cloudDraft.close).toHaveBeenCalledWith({ flush: true });
		expect(state.cloudDraft.clear).not.toHaveBeenCalled();

		state.cloudDraft.close.mockClear();
		state.cloudDraft.clear.mockClear();
		await build('initNewChat')({ fresh: true });
		expect(state.cloudDraft.close).toHaveBeenCalledWith({ flush: true });
		expect(state.cloudDraft.clear).not.toHaveBeenCalled();
	});
});

describe('message viewport resizing', () => {
	it('keeps the end visible when a banner appears, without moving a reader or a selection', () => {
		let resize: () => void;
		const disconnect = vi.fn();
		const node = {
			clientHeight: 600,
			clientWidth: 711,
			scrollHeight: 1800,
			scrollTop: 1200,
			contains: (anchor: unknown) => anchor === node
		};
		const { state, build } = fixture({
			userHasScrolled: false,
			overviewNavigationInFlight: false,
			window: { getSelection: () => null },
			ResizeObserver: class {
				constructor(callback: () => void) {
					resize = callback;
				}
				observe() {}
				disconnect = disconnect;
			}
		});
		const action = build('keepBottomOnResize')(node);
		const measure = (height: number) => {
			node.clientHeight = height;
			resize();
			return node.scrollTop;
		};

		expect(measure(600)).toBe(1200);
		expect(measure(520)).toBe(1280);
		node.scrollTop = 1000;
		expect(measure(440)).toBe(1000);
		node.scrollTop = 1360;
		state.window.getSelection = () => ({ isCollapsed: false, anchorNode: node });
		expect(measure(360)).toBe(1360);
		action.destroy();
		expect(disconnect).toHaveBeenCalledOnce();
	});
});
