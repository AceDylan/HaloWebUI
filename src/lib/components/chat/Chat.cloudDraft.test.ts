import { readFileSync } from 'node:fs';
import { parse, preprocess } from 'svelte/compiler';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import type { SavedWork } from '$lib/apis/personal';
import { createCloudDraftController, restoreFilesFromSaved } from '$lib/utils/chat-cloud-draft';
import { takeLandingPrompt } from '$lib/utils/chat-landing';
import { resolveAvailableChatModelSelectionValues } from '$lib/utils/chat-model-recovery';
import {
	dispatchForModel,
	dispatchLabel,
	isHermesAgentModelId,
	isModeDispatch,
	normalizeHermesRunOptions
} from '$lib/utils/hermes';
import { getTemporaryChatNavigationPath } from '$lib/utils/temporary-chat';

interface AstNode {
	type: string;
	start: number;
	end: number;
	id?: { name?: string };
	init?: AstNode;
	body?: AstNode | AstNode[];
	declarations?: AstNode[];
}

interface ScriptProgram {
	body: AstNode[];
}

let chatCode: string;
let chatInstance: ScriptProgram;
let messageInputCode: string;
let messageInputInstance: ScriptProgram;

beforeAll(async () => {
	const chatFile = process.env.HALO_CHAT_COMPONENT_SOURCE ?? 'src/lib/components/chat/Chat.svelte';
	({ code: chatCode } = await preprocess(readFileSync(chatFile, 'utf8'), vitePreprocess(), {
		filename: chatFile
	}));
	chatInstance = parse(chatCode).instance!.content as unknown as ScriptProgram;

	const inputFile = 'src/lib/components/chat/MessageInput.svelte';
	({ code: messageInputCode } = await preprocess(
		readFileSync(inputFile, 'utf8'),
		vitePreprocess(),
		{ filename: inputFile }
	));
	messageInputInstance = parse(messageInputCode).instance!.content as unknown as ScriptProgram;
});

const sourceOf = (code: string, node: Pick<AstNode, 'start' | 'end'>) =>
	code.slice(node.start, node.end);

const findDeclaration = (instance: ScriptProgram, code: string, name: string) => {
	for (const node of instance.body) {
		if (node.type === 'FunctionDeclaration' && node.id?.name === name) {
			return `(${sourceOf(code, node)})`;
		}
		if (node.type === 'VariableDeclaration' && Array.isArray(node.declarations)) {
			const decl = node.declarations.find((d) => d.id?.name === name);
			if (decl?.init) return sourceOf(code, decl.init);
		}
	}
	throw new Error(`Missing declaration: ${name}`);
};

const findReactive = (instance: ScriptProgram, code: string, marker: string) => {
	const found = instance.body.find(
		(node) =>
			node.type === 'LabeledStatement' &&
			node.body &&
			!Array.isArray(node.body) &&
			sourceOf(code, node.body).includes(marker)
	);
	if (!found || !found.body || Array.isArray(found.body)) {
		throw new Error(`Missing reactive statement containing: ${marker}`);
	}
	return sourceOf(code, found.body);
};

const runInContext = (source: string, store: Record<string, unknown>, expression = true) => {
	const stubs: Record<string, unknown> = {};
	const context = new Proxy(store, {
		has: (target, key) => typeof key === 'string' && (key in target || !(key in globalThis)),
		get: (target, key) =>
			typeof key === 'string'
				? key in target
					? target[key]
					: (stubs[key] ??= vi.fn())
				: undefined,
		set: (target, key, value) => {
			target[key as string] = value;
			return true;
		}
	});
	return new Function(
		'context',
		expression ? `with (context) { return (${source}); }` : `with (context) { ${source} }`
	)(context);
};

const LONG_DRAFT_A = '这是对话 A 里刚刚编辑好、超过三十个字的未发送草稿内容，切换页面前必须安全保存。';
const LONG_DRAFT_NEW = '这是新对话里原本就保存好的一份云草稿，绝对不能被旧对话的草稿覆盖。';

const makeSavedRow = (overrides: Partial<SavedWork>): SavedWork => ({
	id: 'new',
	title: '草稿',
	revision: 'rev-1',
	text: LONG_DRAFT_NEW,
	files: [],
	attachments: [],
	dispatch: '',
	models: ['model-a'],
	origin: '',
	directory: '',
	delivery: '',
	device: '电脑',
	device_id: 'dev-local',
	auto: true,
	at: 1700000000,
	...overrides
});

const buildChatHarness = (href: string, initialChatId = '', chatIdProp = '') => {
	const location = { href: new URL(href).href };
	const remoteDrafts = new Map<string, SavedWork>();
	const apiLog: Array<{ op: string; key: string; text?: string }> = [];
	const dismissed = new Map<string, string>();
	let revSeq = 0;

	const savedEntry = vi.fn(async (_kind: string, key: string) => {
		apiLog.push({ op: 'GET', key });
		return remoteDrafts.get(key) ?? null;
	});
	const saveWork = vi.fn(
		async (_kind: string, key: string, value: Partial<SavedWork>, expected?: string | null) => {
			void expected;
			apiLog.push({ op: 'PUT', key, text: value.text ?? '' });
		const revision = `rev-${++revSeq}`;
		remoteDrafts.set(
			key,
			makeSavedRow({
				id: key,
				revision,
				text: value.text ?? '',
				models: value.models ?? [],
				dispatch: value.dispatch ?? '',
				origin: value.origin ?? '',
				device_id: value.device_id ?? 'dev-local'
			})
		);
		return { revision };
	});
	const removeWork = vi.fn(async (_kind: string, row: SavedWork) => {
		apiLog.push({ op: 'DELETE', key: row.id });
		remoteDrafts.delete(row.id);
		return true;
	});

	const chatIdSubscribers: Array<(value: string) => unknown> = [];
	const chatId = {
		value: initialChatId,
		set: vi.fn((value: string) => {
			if (value === chatId.value) return;
			chatId.value = value;
			for (const fn of chatIdSubscribers) fn(value);
		}),
		subscribe: (fn: (value: string) => unknown) => {
			chatIdSubscribers.push(fn);
			fn(chatId.value);
			return () => {
				const idx = chatIdSubscribers.indexOf(fn);
				if (idx >= 0) chatIdSubscribers.splice(idx, 1);
			};
		}
	};

	const getPromptById = vi.fn(
		async (): Promise<{ id: string; name: string; command: string; content: string } | null> => null
	);
	const resolveLegacyTemplate = vi.fn(
		async (): Promise<{ prompt_id: string | null }> => ({ prompt_id: null })
	);
	const cloudDraft = createCloudDraftController({
		deviceId: 'dev-local',
		load: (key) => savedEntry('chat', key),
		save: (key, value, expected) => saveWork('chat', key, value, expected),
		remove: (row) => removeWork('chat', row as SavedWork),
		isDismissed: (key, rev) => dismissed.get(key) === rev,
		markDismissed: (key, rev) => {
			dismissed.set(key, rev);
		},
		onOfferChange: (row) => {
			store.cloudDraftOffer = row;
		}
	});

	const store = {
		window: {
			innerWidth: 1280,
			get location() {
				return new URL(location.href);
			}
		},
		document: { getElementById: () => null },
		localStorage: { token: 'tok' },
		sessionStorage: { getItem: () => null, removeItem: vi.fn(), setItem: vi.fn() },
		$page: { url: new URL(href), state: {} },
		replaceState: vi.fn((path: string) => {
			location.href = new URL(path, location.href).href;
		}),
		chatId,
		chatIdProp,
		chatDestroyed: false,
		activeChatLoadToken: 0,
		loading: false,
		composerStateSyncReady: false,
		webSearchSelectionSyncReady: false,
		clearingChatIdForNewChat: false,
		$modelsStatus: 'ready',
		$models: [{ id: 'model-a', name: 'Model A' }],
		modelsMap: new Map([['model-a', { id: 'model-a', name: 'Model A' }]]),
		$config: { hermes_agent_model_ids: [] as string[] },
		$settings: { models: ['model-a'] },
		$selectedAssistantScene: null,
		$temporaryChatEnabled: false,
		$user: { id: 'u1', role: 'user' },
		selectedModels: ['model-a'],
		hermesOptions: { dispatch: '' },
		prompt: '',
		files: [] as unknown[],
		history: { messages: {}, currentId: null },
		messageQueue: [] as unknown[],
		cloudDraftOffer: null as SavedWork | null,
		cloudDraftOpenKey: '',
		cloudDraftOpenToken: -1,
		cloudDraftOpenChatId: '',
		cloudDraftOpenUserId: '',
		cloudDraftBlockedToken: -1,
		initializedChatToken: -1,
		initializedChatId: '',
		promptToInsert: null as { nonce: number; prompt: { id: string } } | null,
		promptInsertNonce: 0,
		cloudDraft,
		savedEntry,
		saveWork,
		removeWork,
		getPromptById,
		resolveLegacyTemplate,
		getUserSettings: vi.fn(async () => ({ ui: {} })),
		get: () => ({}),
		settings: { set: vi.fn() },
		chatTitle: { set: vi.fn() },
		showControls: { set: vi.fn() },
		showCallOverlay: { set: vi.fn() },
		showLiveVoice: { set: vi.fn() },
		showOverview: { set: vi.fn() },
		showArtifacts: { set: vi.fn() },
		expandedSelectionThreadId: { set: vi.fn() },
		selectedAssistantScene: { set: vi.fn() },
		toast: { error: vi.fn(), warning: vi.fn(), info: vi.fn(), success: vi.fn() },
		tick: vi.fn(async (): Promise<void> => undefined),
		getNewChatStateInheritanceEnabled: () => false,
		getPreferredDefaultWebSearchMode: () => 'off',
		createEmptySelectionThreads: () => ({}),
		safeParseStoredJson: (_v: unknown, fallback: unknown) => fallback,
		toChatAssistantSnapshot: () => null,
		PENDING_ASSISTANT_STORAGE_KEY: 'pending-assistant',
		NEW_CHAT_HERMES_RUN_OPTIONS: { dispatch: '' },
		getModelById: (id: string) => (id === 'model-a' ? { id: 'model-a', name: 'Model A' } : null),
		getCanonicalModelId: (id: string) => id,
		getModelSelectionId: (m: { id: string }) => m.id,
		resolveAvailableChatModelSelectionValues,
		getTemporaryChatNavigationPath,
		takeLandingPrompt,
		syncTemporaryChatState: () => ({
			enabled: false,
			defaultEnabled: false,
			enforced: false,
			allowed: true
		}),
		restoreFilesFromSaved,
		isHermesAgentModelId,
		normalizeHermesRunOptions,
		dispatchForModel,
		isCloudDraftDismissed: (key: string, rev: string) => dismissed.get(key) === rev,
		markCloudDraftDismissed: (key: string, rev: string) => {
			dismissed.set(key, rev);
		},
		resetCloudDraftSession: null as unknown,
		getCloudDraftSnapshot: null as unknown,
		applyCloudDraftRow: null as unknown,
		loadPromptToInsert: null as unknown,
		checkLandingDraftAndPrompt: null as unknown,
		initNewChat: null as unknown,
		onChatIdCleared: (() => undefined) as (value: string) => unknown
	};
	const storeRecord = store as unknown as Record<string, unknown>;
	Object.defineProperty(store, '$chatId', { get: () => chatId.value });

	store.resetCloudDraftSession = runInContext(
		findDeclaration(chatInstance, chatCode, 'resetCloudDraftSession'),
		storeRecord
	);
	store.getCloudDraftSnapshot = runInContext(
		findDeclaration(chatInstance, chatCode, 'getCloudDraftSnapshot'),
		storeRecord
	);
	store.applyCloudDraftRow = runInContext(
		findDeclaration(chatInstance, chatCode, 'applyCloudDraftRow'),
		storeRecord
	);
	store.loadPromptToInsert = runInContext(
		findDeclaration(chatInstance, chatCode, 'loadPromptToInsert'),
		storeRecord
	);
	store.checkLandingDraftAndPrompt = runInContext(
		findDeclaration(chatInstance, chatCode, 'checkLandingDraftAndPrompt'),
		storeRecord
	);
	store.initNewChat = runInContext(
		findDeclaration(chatInstance, chatCode, 'initNewChat'),
		storeRecord
	);
	store.onChatIdCleared = runInContext(
		findDeclaration(chatInstance, chatCode, 'onChatIdCleared'),
		storeRecord
	) as (value: string) => unknown;

	const leaveGuardBlock = findReactive(
		chatInstance,
		chatCode,
		'initializedChatToken === activeChatLoadToken && initializedChatId && !$chatId'
	);
	const landingReadyBlock = findReactive(chatInstance, chatCode, 'chatLandingReady =');
	const cloudDraftOpenBlock = findReactive(chatInstance, chatCode, 'promotingNewChatToId');
	const cloudDraftEditBlock = findReactive(chatInstance, chatCode, 'cloudDraft.edit(');
	const checkLandingBlock = findReactive(chatInstance, chatCode, 'checkLandingDraftAndPrompt()');

	const flushReactive = () => {
		runInContext(leaveGuardBlock, storeRecord, false);
		runInContext(landingReadyBlock, storeRecord, false);
		runInContext(cloudDraftOpenBlock, storeRecord, false);
		runInContext(cloudDraftEditBlock, storeRecord, false);
		runInContext(checkLandingBlock, storeRecord, false);
	};

	const destroy = async () => {
		store.chatDestroyed = true;
		store.cloudDraftOpenKey = '';
		store.cloudDraftOpenToken = -1;
		store.cloudDraftOpenChatId = '';
		store.cloudDraftOpenUserId = '';
		store.initializedChatToken = -1;
		store.initializedChatId = '';
		await store.cloudDraft.close({ flush: true });
	};

	return { store, location, chatId, remoteDrafts, apiLog, flushReactive, destroy };
};

describe('Chat cloud draft lifecycle & landing params', () => {
	it('flushes chat A and leaves "new" untouched when leaving /c/A via chatId.set("") and destroy', async () => {
		const { store, chatId, remoteDrafts, apiLog, flushReactive, destroy } = buildChatHarness(
			'https://halo.example/c/A',
			'A',
			'A'
		);
		remoteDrafts.set('new', makeSavedRow({ id: 'new', text: LONG_DRAFT_NEW, origin: '' }));

		// Simulate /c/A load completion.
		store.activeChatLoadToken = 1;
		store.initializedChatToken = 1;
		store.initializedChatId = 'A';
		store.composerStateSyncReady = true;
		flushReactive();
		await vi.waitFor(() => expect(apiLog.some((e) => e.op === 'GET' && e.key === 'A')).toBe(true));

		// User edits draft in /c/A (within the 4s debounce window, not yet saved).
		store.prompt = LONG_DRAFT_A;
		flushReactive();
		expect(apiLog.filter((e) => e.op === 'PUT')).toHaveLength(0);

		// User clicks sidebar item (leaveChatForMode / enterAssistantScene): chatId.set('') then destroy.
		chatId.set('');
		flushReactive();
		await destroy();

		await vi.waitFor(() =>
			expect(apiLog.some((e) => e.op === 'PUT' && e.key === 'A' && e.text === LONG_DRAFT_A)).toBe(
				true
			)
		);
		// Must never open or overwrite 'new'.
		expect(apiLog.some((e) => e.key === 'new')).toBe(false);
		expect(remoteDrafts.get('new')?.text).toBe(LONG_DRAFT_NEW);
		expect(remoteDrafts.get('A')?.text).toBe(LONG_DRAFT_A);
	});

	it('clears the linked "new" draft when promoting an empty chat to a newly created chat id', async () => {
		const { store, chatId, remoteDrafts, apiLog, flushReactive } = buildChatHarness(
			'https://halo.example/',
			'',
			''
		);
		remoteDrafts.set('new', makeSavedRow({ id: 'new', text: LONG_DRAFT_NEW, origin: '' }));

		// Home page initialized and linked to 'new'.
		store.activeChatLoadToken = 1;
		store.initializedChatToken = 1;
		store.initializedChatId = '';
		store.composerStateSyncReady = true;
		store.prompt = LONG_DRAFT_NEW;
		flushReactive();
		await vi.waitFor(() => expect(store.cloudDraft.getLinkedRow()?.id).toBe('new'));

		// First message finishes creating chat 'B' while the user typed new text in the composer.
		store.prompt = '新对话发出后继续输入的一段新草稿内容，应该归到新对话 B 而不是留在 new 里。';
		store.initializedChatId = 'B';
		chatId.set('B');
		flushReactive();

		await vi.waitFor(() =>
			expect(apiLog.some((e) => e.op === 'DELETE' && e.key === 'new')).toBe(true)
		);
		await vi.waitFor(() => expect(apiLog.some((e) => e.op === 'GET' && e.key === 'B')).toBe(true));
		expect(remoteDrafts.has('new')).toBe(false);
	});

	it('fills ?usePrompt= on initial home mount when models are already ready', async () => {
		const { store, location, chatId, flushReactive } = buildChatHarness(
			'https://halo.example/?usePrompt=prompt-42',
			'',
			''
		);
		store.getPromptById.mockResolvedValueOnce({
			id: 'prompt-42',
			name: '周报模板',
			command: 'tpl-12345678',
			content: '请帮我整理本周进展'
		});

		// Replicate onMount order: subscribe(onChatIdCleared) queues initNewChat behind tick(),
		// then onMount synchronously sets composerStateSyncReady = true before initNewChat runs.
		let finishTick!: () => void;
		store.tick = vi.fn(
			() =>
				new Promise<void>((resolve) => {
					finishTick = resolve;
				})
		);
		chatId.subscribe(store.onChatIdCleared);
		store.composerStateSyncReady = true;
		flushReactive();

		// Before initNewChat completes, the URL param must NOT be consumed or discarded.
		expect(new URL(location.href).searchParams.get('usePrompt')).toBe('prompt-42');
		expect(store.getPromptById).not.toHaveBeenCalled();

		// Let initNewChat run to completion, then flush reactive updates.
		finishTick();
		await vi.waitFor(() => expect(store.initializedChatToken).toBe(1));
		flushReactive();

		await vi.waitFor(() => expect(store.promptToInsert?.prompt?.id).toBe('prompt-42'));
		expect(new URL(location.href).searchParams.get('usePrompt')).toBeNull();
	});

	it('fills ?resume=chat&entry= on initial home mount when models are already ready', async () => {
		const { store, location, chatId, remoteDrafts, flushReactive } = buildChatHarness(
			'https://halo.example/?resume=chat&entry=draft-home',
			'',
			''
		);
		remoteDrafts.set(
			'draft-home',
			makeSavedRow({
				id: 'draft-home',
				origin: '',
				text: '这是一条无归属对话的未发送草稿，首页首次挂载时应成功带入。'
			})
		);

		let finishTick!: () => void;
		store.tick = vi.fn(
			() =>
				new Promise<void>((resolve) => {
					finishTick = resolve;
				})
		);
		chatId.subscribe(store.onChatIdCleared);
		store.composerStateSyncReady = true;
		flushReactive();

		expect(new URL(location.href).searchParams.get('resume')).toBe('chat');

		finishTick();
		await vi.waitFor(() => expect(store.initializedChatToken).toBe(1));
		flushReactive();

		await vi.waitFor(() =>
			expect(store.prompt).toBe('这是一条无归属对话的未发送草稿，首页首次挂载时应成功带入。')
		);
		expect(new URL(location.href).searchParams.get('resume')).toBeNull();
		expect(new URL(location.href).searchParams.get('entry')).toBeNull();
	});

	it('fills ?resume=template&entry= on initial home mount when models are already ready', async () => {
		const { store, location, chatId, flushReactive } = buildChatHarness(
			'https://halo.example/?resume=template&entry=legacy-9',
			'',
			''
		);
		store.resolveLegacyTemplate.mockResolvedValueOnce({ prompt_id: 'prompt-migrated-9' });
		store.getPromptById.mockResolvedValueOnce({
			id: 'prompt-migrated-9',
			name: '旧模板',
			command: 'tpl-99999999',
			content: '迁移后的旧模板正文'
		});

		let finishTick!: () => void;
		store.tick = vi.fn(
			() =>
				new Promise<void>((resolve) => {
					finishTick = resolve;
				})
		);
		chatId.subscribe(store.onChatIdCleared);
		store.composerStateSyncReady = true;
		flushReactive();

		expect(new URL(location.href).searchParams.get('resume')).toBe('template');
		expect(store.resolveLegacyTemplate).not.toHaveBeenCalled();

		finishTick();
		await vi.waitFor(() => expect(store.initializedChatToken).toBe(1));
		flushReactive();

		await vi.waitFor(() => expect(store.promptToInsert?.prompt?.id).toBe('prompt-migrated-9'));
		expect(store.resolveLegacyTemplate).toHaveBeenCalledWith('legacy-9');
		expect(new URL(location.href).searchParams.get('resume')).toBeNull();
	});

	it('keeps current dispatch and notifies when inserting a mode-dispatch prompt while modeBlockedReason is set', () => {
		const toastInfo = vi.fn();
		const store: Record<string, unknown> = {
			files: [],
			hermesOptions: { dispatch: 'codex', model: 'm', provider: 'p' },
			showHermesOptions: true,
			modeBlockedReason: '并排多个模型时只能直接回答',
			restoreFilesFromSaved,
			normalizeHermesRunOptions,
			dispatchForModel,
			isModeDispatch,
			dispatchLabel,
			toast: { info: toastInfo, warning: vi.fn() }
		};
		const applyPromptExtras = runInContext(
			findDeclaration(messageInputInstance, messageInputCode, 'applyPromptExtras'),
			store
		) as (meta?: { dispatch?: string }) => void;
		applyPromptExtras({ dispatch: 'answer' });
		expect((store.hermesOptions as { dispatch: string }).dispatch).toBe('codex');
		expect(toastInfo).toHaveBeenCalledTimes(1);
		expect(toastInfo.mock.calls[0][0]).toContain('精答');
		expect(toastInfo.mock.calls[0][0]).toContain('并排多个模型时只能直接回答');
	});
});
