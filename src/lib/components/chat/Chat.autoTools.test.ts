import { readFileSync } from 'node:fs';
import { compile, parse, preprocess } from 'svelte/compiler';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import {
	resolveAutoToolIds,
	WEBOBSIDIAN_VAULT_TOOL_ID,
	type AutoToolLike,
	type AutoToolModelLike
} from '$lib/utils/auto-tools';
import { resolveAvailableChatModelSelectionValues } from '$lib/utils/chat-model-recovery';
import type { HermesRunOptions } from '$lib/utils/hermes';
import { readSavedComposer } from './chat-composer-state';
import { getTemporaryChatNavigationPath } from '$lib/utils/temporary-chat';

// Runs the real setToolIds / initNewChat / requestChatLoad / loadChat functions from Chat.svelte
// and toggleToolEnabled from InputMenu.svelte against lightweight component state.

let chatFilename: string;
let chatRaw: string;
let chatCode: string;
let chatSourceOf: (name: string) => string;

let inputMenuFilename: string;
let inputMenuRaw: string;
let inputMenuCode: string;
let inputMenuFunctionOf: (name: string) => string;

const sliceNodeSource = (source: string, node: object) => {
	if (
		'start' in node &&
		typeof node.start === 'number' &&
		'end' in node &&
		typeof node.end === 'number'
	) {
		return source.slice(node.start, node.end);
	}
	throw new Error('Svelte script node is missing source offsets');
};

beforeAll(async () => {
	chatFilename = process.env.HALO_CHAT_COMPONENT_SOURCE ?? 'src/lib/components/chat/Chat.svelte';
	chatRaw = readFileSync(chatFilename, 'utf8');
	({ code: chatCode } = await preprocess(chatRaw, vitePreprocess(), {
		filename: chatFilename
	}));
	const chatAst = parse(chatCode);
	const chatDeclarations =
		chatAst.instance?.content.body.flatMap((node) =>
			node.type === 'VariableDeclaration' ? node.declarations : []
		) ?? [];
	chatSourceOf = (name) => {
		const declaration = chatDeclarations.find(
			(node) => node.id.type === 'Identifier' && node.id.name === name
		);
		if (!declaration?.init) {
			throw new Error(`Chat.svelte no longer declares ${name}`);
		}
		return sliceNodeSource(chatCode, declaration.init);
	};

	inputMenuFilename = 'src/lib/components/chat/MessageInput/InputMenu.svelte';
	inputMenuRaw = readFileSync(inputMenuFilename, 'utf8');
	({ code: inputMenuCode } = await preprocess(inputMenuRaw, vitePreprocess(), {
		filename: inputMenuFilename
	}));
	const menuAst = parse(inputMenuCode);
	inputMenuFunctionOf = (name) => {
		const fn = menuAst.instance?.content.body.find(
			(node) => node.type === 'FunctionDeclaration' && node.id?.name === name
		);
		if (!fn) {
			throw new Error(`InputMenu.svelte no longer declares function ${name}`);
		}
		return sliceNodeSource(inputMenuCode, fn);
	};
});

const VAULT_TOOL = {
	id: WEBOBSIDIAN_VAULT_TOOL_ID,
	name: 'WebObsidian Vault (read-only)'
};
const OTHER_TOOL = {
	id: 'custom_search',
	name: 'Custom Search'
};

const GPT_CHAT = {
	id: 'modelref::openai::personal::id:13c104eb::gpt-chat',
	name: 'gpt-chat',
	model_id: 'gpt-chat',
	owned_by: 'openai',
	model_ref: { provider: 'openai', source: 'personal', connection_id: '13c104eb' }
};
const CLAUDE_CHAT = {
	id: 'modelref::openai::personal::id:13c104eb::claude-chat',
	name: 'claude-chat',
	model_id: 'claude-chat',
	owned_by: 'openai',
	model_ref: { provider: 'openai', source: 'personal', connection_id: '13c104eb' }
};
const UNKNOWN_CHAT = {
	id: 'foo-chat',
	name: 'foo-chat',
	owned_by: 'openai'
};
const MODEL_WITH_DEFAULT_TOOL = {
	id: 'gpt-with-tool',
	name: 'gpt-with-tool',
	owned_by: 'openai',
	info: {
		meta: {
			toolIds: [OTHER_TOOL.id]
		}
	}
};
const HERMES_AGENT = {
	id: 'modelref::openai::personal::id:ee5e02db::hermes-agent',
	name: 'hermes-agent',
	model_id: 'hermes-agent',
	owned_by: 'openai',
	model_ref: { provider: 'openai', source: 'personal', connection_id: 'ee5e02db' }
};
const GPT_IMAGE = {
	id: 'gpt-image',
	name: 'gpt-image',
	owned_by: 'openai'
};
const SORA_VIDEO = {
	id: 'sora-2',
	name: 'sora-2',
	owned_by: 'openai'
};
const DISABLED_FC_CHAT = {
	id: 'no-tools-chat',
	name: 'no-tools-chat',
	owned_by: 'openai',
	info: {
		params: {
			function_calling: 'off'
		}
	}
};

const ALL_MODELS = [
	GPT_CHAT,
	CLAUDE_CHAT,
	UNKNOWN_CHAT,
	MODEL_WITH_DEFAULT_TOOL,
	HERMES_AGENT,
	GPT_IMAGE,
	SORA_VIDEO,
	DISABLED_FC_CHAT
];

type HarnessModel = AutoToolModelLike & { id: string };

type ChatHarnessState = Record<string, unknown> & {
	$chatId: string;
	$models: HarnessModel[];
	$tools: AutoToolLike[] | null;
	activeChatLoadToken: number;
	atSelectedModel: HarnessModel | undefined;
	hasPersistedComposerState: boolean;
	hermesOptions: { dispatch: HermesRunOptions['dispatch'] | null };
	loading: boolean;
	modelsMap: Map<string, HarnessModel>;
	selectedModels: string[];
	selectedToolIds: string[];
	toolAutoSelectActive: boolean;
	toolSelectionTouched: boolean;
};

const createChatHarness = (overrides: Partial<ChatHarnessState> = {}) => {
	const modelsList = overrides.$models ?? ALL_MODELS;
	const state: ChatHarnessState = {
		localStorage: { token: 'test-token' },
		sessionStorage: { getItem: () => null, removeItem: vi.fn(), setItem: vi.fn() },
		document: { getElementById: () => null },
		window: { location: new URL('https://halo.example/') },
		console: { error: vi.fn() },
		$page: { url: new URL('https://halo.example/'), state: {} },
		$config: { hermes_agent_model_ids: ['hermes-agent'] },
		$settings: { models: [GPT_CHAT.id] },
		$models: modelsList,
		$selectedAssistantScene: null,
		$temporaryChatEnabled: false,
		$i18n: { t: (text: string) => text },
		$chatId: '',
		chatIdProp: '',
		activeChatLoadToken: 0,
		loading: false,
		freshChatActive: false,
		clearingChatIdForNewChat: false,
		hasPersistedComposerState: false,
		composerStateSyncReady: false,
		webSearchSelectionSyncReady: false,
		selectedModels: [GPT_CHAT.id],
		atSelectedModel: undefined,
		multiModelDiscussionEnabled: false,
		hermesOptions: { dispatch: null },
		EMPTY_HERMES_RUN_OPTIONS: { dispatch: null },
		NEW_CHAT_HERMES_RUN_OPTIONS: { dispatch: null },
		selectedToolIds: [],
		toolSelectionTouched: false,
		toolAutoSelectActive: true,
		selectedSkillIds: [],
		skillSelectionTouched: false,
		history: { messages: {}, currentId: null },
		chat: null,
		persistedChatSnapshot: null,
		prompt: '',
		files: [],
		chatFiles: [],
		params: {},
		messageQueue: [],
		modelsMap: new Map(modelsList.map((model) => [model.id, model])),
		$tools: [VAULT_TOOL, OTHER_TOOL],
		getTools: vi.fn(async () => [VAULT_TOOL, OTHER_TOOL]),
		getChatById: vi.fn(),
		getChatContextById: vi.fn(async () => ({ tags: [], task_ids: [] })),
		getUserSettings: vi.fn(async () => ({ ui: {} })),
		ensureModels: vi.fn(async () => undefined),
		tick: vi.fn(async () => undefined),
		goto: vi.fn(async () => undefined),
		replaceState: vi.fn(),
		toast: { error: vi.fn() },
		get: () => ({}),
		getCanonicalModelId: (id: string) => id,
		getModelSelectionId: (model: HarnessModel) => model.id,
		getNewChatStateInheritanceEnabled: () => false,
		getPreferredDefaultWebSearchMode: () => 'off',
		createEmptySelectionThreads: () => ({}),
		normalizeSelectionThreads: (v: unknown) => v ?? {},
		safeParseStoredJson: (_v: unknown, fallback: unknown) => fallback,
		toChatAssistantSnapshot: () => null,
		PENDING_ASSISTANT_STORAGE_KEY: 'pending-assistant',
		syncTemporaryChatState: () => ({
			enabled: false,
			defaultEnabled: false,
			enforced: false,
			allowed: true
		}),
		takeLandingPrompt: () => null,
		takeChatImageHandoff: () => null,
		takeHandoff: () => null,
		isHermesSessionId: () => false,
		resolveAvailableChatModelSelectionValues,
		getTemporaryChatNavigationPath,
		resolveAutoToolIds,
		composerStatePersister: { cancel: vi.fn(), schedule: vi.fn(), markPersisted: vi.fn() },
		buildComposerStatePayload: () => ({}),
		composerStorage: { readInput: () => null, readSession: () => null },
		readSavedComposer,
		liveChatSync: { requestMissed: vi.fn() },
		chatTitle: { set: vi.fn() },
		showControls: { set: vi.fn() },
		showCallOverlay: { set: vi.fn() },
		showLiveVoice: { set: vi.fn() },
		showOverview: { set: vi.fn() },
		showArtifacts: { set: vi.fn() },
		selectedAssistantScene: { set: vi.fn() },
		expandedSelectionThreadId: { set: vi.fn() },
		settings: { set: vi.fn() },
		...overrides
	};

	state.chatId = {
		set: vi.fn((id: string) => {
			state.$chatId = id;
		})
	};
	const tools = {
		set: vi.fn((value: ChatHarnessState['$tools']) => {
			state.$tools = value;
		})
	};
	if (!overrides.getModelById) {
		state.getModelById = (id: string) => state.modelsMap.get(id);
	}

	const noops: Record<string, ReturnType<typeof vi.fn>> = {};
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
		new Function('context', `with (context) { return ${chatSourceOf(name)}; }`)(context);

	state.sameIds = build('sameIds');
	const setToolIds: () => Promise<void> = build('setToolIds');
	return { state: Object.assign(state, { tools, setToolIds }), build };
};

describe('Chat.svelte setToolIds real logic', () => {
	it('skips updates while loading, touched, persisted, or when $tools is not an array', async () => {
		const initial = [OTHER_TOOL.id];

		for (const guard of [
			{ loading: true },
			{ toolSelectionTouched: true },
			{ hasPersistedComposerState: true },
			{ $tools: null, getTools: vi.fn(async () => null) },
			{ $tools: null, getTools: vi.fn(async () => Promise.reject(new Error('network down'))) }
		]) {
			const { state } = createChatHarness({
				selectedToolIds: initial,
				...guard
			});
			await expect(state.setToolIds()).resolves.toBeUndefined();
			expect(state.selectedToolIds).toBe(initial);
		}
	});

	it('loads tools via getTools when $tools is initially null and selects vault on success', async () => {
		const { state } = createChatHarness({
			$tools: null,
			getTools: vi.fn(async () => [VAULT_TOOL, OTHER_TOOL])
		});

		await state.setToolIds();

		expect(state.getTools).toHaveBeenCalledWith('test-token');
		expect(state.tools.set).toHaveBeenCalledWith([VAULT_TOOL, OTHER_TOOL]);
		expect(state.selectedToolIds).toEqual([WEBOBSIDIAN_VAULT_TOOL_ID]);
	});

	it('auto-selects vault for single non-Hermes chat models, clears for Hermes/non-tool models, and re-selects on switch back', async () => {
		const { state } = createChatHarness({
			selectedModels: [GPT_CHAT.id],
			toolAutoSelectActive: true
		});

		await state.setToolIds();
		expect(state.selectedToolIds).toEqual([WEBOBSIDIAN_VAULT_TOOL_ID]);

		state.selectedModels = [HERMES_AGENT.id];
		await state.setToolIds();
		expect(state.selectedToolIds).toEqual([]);

		state.selectedModels = [CLAUDE_CHAT.id];
		await state.setToolIds();
		expect(state.selectedToolIds).toEqual([WEBOBSIDIAN_VAULT_TOOL_ID]);

		for (const excluded of [GPT_IMAGE, SORA_VIDEO, DISABLED_FC_CHAT]) {
			state.selectedModels = [excluded.id];
			await state.setToolIds();
			expect(state.selectedToolIds).toEqual([]);
		}

		// Future unknown chat models qualify automatically.
		state.selectedModels = [UNKNOWN_CHAT.id];
		await state.setToolIds();
		expect(state.selectedToolIds).toEqual([WEBOBSIDIAN_VAULT_TOOL_ID]);
	});

	it('clears vault on multi-model, discuss dispatch, legacy multiModelDiscussionEnabled, and empty selection, preserving other tools', async () => {
		const { state } = createChatHarness({
			selectedModels: [MODEL_WITH_DEFAULT_TOOL.id],
			toolAutoSelectActive: true
		});

		await state.setToolIds();
		expect(state.selectedToolIds).toEqual([OTHER_TOOL.id, WEBOBSIDIAN_VAULT_TOOL_ID]);

		// Mode picker: 方式 → 讨论
		state.hermesOptions = { dispatch: 'discuss' };
		await state.setToolIds();
		expect(state.selectedToolIds).toEqual([OTHER_TOOL.id]);

		// Leave 讨论 → vault comes back
		state.hermesOptions = { dispatch: null };
		await state.setToolIds();
		expect(state.selectedToolIds).toEqual([OTHER_TOOL.id, WEBOBSIDIAN_VAULT_TOOL_ID]);

		// Legacy multi-model discussion toggle
		state.multiModelDiscussionEnabled = true;
		await state.setToolIds();
		expect(state.selectedToolIds).toEqual([OTHER_TOOL.id]);
		state.multiModelDiscussionEnabled = false;
		await state.setToolIds();
		expect(state.selectedToolIds).toEqual([OTHER_TOOL.id, WEBOBSIDIAN_VAULT_TOOL_ID]);

		// Selecting multiple models at once
		state.selectedModels = [MODEL_WITH_DEFAULT_TOOL.id, CLAUDE_CHAT.id];
		await state.setToolIds();
		expect(state.selectedToolIds).toEqual([OTHER_TOOL.id]);

		// Returning to single model restores vault
		state.selectedModels = [MODEL_WITH_DEFAULT_TOOL.id];
		await state.setToolIds();
		expect(state.selectedToolIds).toEqual([OTHER_TOOL.id, WEBOBSIDIAN_VAULT_TOOL_ID]);

		// Empty model selection [''] clears auto-selected vault
		state.selectedModels = [''];
		await state.setToolIds();
		expect(state.selectedToolIds).toEqual([OTHER_TOOL.id]);
	});

	it('uses @-mentioned atSelectedModel unless discuss dispatch is active', async () => {
		const { state } = createChatHarness({
			selectedModels: [HERMES_AGENT.id],
			atSelectedModel: CLAUDE_CHAT,
			toolAutoSelectActive: true
		});

		await state.setToolIds();
		expect(state.selectedToolIds).toEqual([WEBOBSIDIAN_VAULT_TOOL_ID]);

		state.hermesOptions = { dispatch: 'discuss' };
		await state.setToolIds();
		expect(state.selectedToolIds).toEqual([]);

		state.hermesOptions = { dispatch: null };
		state.atSelectedModel = HERMES_AGENT;
		await state.setToolIds();
		expect(state.selectedToolIds).toEqual([]);
	});

	it('waits when modelsMap has not loaded the selected model yet, then selects vault once ready', async () => {
		const initial = [OTHER_TOOL.id];
		const { state } = createChatHarness({
			selectedModels: [GPT_CHAT.id],
			modelsMap: new Map(),
			selectedToolIds: initial,
			toolAutoSelectActive: true
		});

		await state.setToolIds();
		expect(state.selectedToolIds).toBe(initial);

		state.modelsMap = new Map([[GPT_CHAT.id, GPT_CHAT]]);
		await state.setToolIds();
		expect(state.selectedToolIds).toEqual([WEBOBSIDIAN_VAULT_TOOL_ID]);
	});

	it('does not add vault when toolAutoSelectActive is false (existing chat without composer_state)', async () => {
		const { state } = createChatHarness({
			selectedModels: [MODEL_WITH_DEFAULT_TOOL.id],
			toolAutoSelectActive: false
		});

		await state.setToolIds();
		expect(state.selectedToolIds).toEqual([OTHER_TOOL.id]);

		state.selectedModels = [GPT_CHAT.id];
		await state.setToolIds();
		expect(state.selectedToolIds).toEqual([]);
	});

	it('preserves selectedToolIds array reference when resolved IDs are unchanged (sameIds)', async () => {
		const { state } = createChatHarness({
			selectedModels: [GPT_CHAT.id],
			toolAutoSelectActive: true
		});

		await state.setToolIds();
		const firstRef = state.selectedToolIds;
		expect(firstRef).toEqual([WEBOBSIDIAN_VAULT_TOOL_ID]);

		await state.setToolIds();
		expect(state.selectedToolIds).toBe(firstRef);
	});

	it('respects user manual edits across subsequent model and dispatch switches', async () => {
		const { state } = createChatHarness({
			selectedModels: [GPT_CHAT.id],
			toolAutoSelectActive: true
		});

		await state.setToolIds();
		expect(state.selectedToolIds).toEqual([WEBOBSIDIAN_VAULT_TOOL_ID]);

		// User manually unchecks vault -> subsequent switches must not re-enable it
		state.selectedToolIds = [];
		state.toolSelectionTouched = true;
		state.selectedModels = [HERMES_AGENT.id];
		await state.setToolIds();
		state.hermesOptions = { dispatch: 'discuss' };
		await state.setToolIds();
		state.hermesOptions = { dispatch: null };
		state.selectedModels = [CLAUDE_CHAT.id];
		await state.setToolIds();
		expect(state.selectedToolIds).toEqual([]);

		// User manually enables vault on Hermes -> staying on or switching to Hermes must not remove it
		const { state: hermesState } = createChatHarness({
			selectedModels: [HERMES_AGENT.id],
			toolAutoSelectActive: true
		});
		await hermesState.setToolIds();
		expect(hermesState.selectedToolIds).toEqual([]);

		hermesState.selectedToolIds = [WEBOBSIDIAN_VAULT_TOOL_ID];
		hermesState.toolSelectionTouched = true;
		await hermesState.setToolIds();
		expect(hermesState.selectedToolIds).toEqual([WEBOBSIDIAN_VAULT_TOOL_ID]);
	});
});

describe('Chat.svelte lifecycle flags for toolAutoSelectActive', () => {
	it('enables toolAutoSelectActive inside onMount when !chatIdProp (fallback for stale $chatId on /)', () => {
		const onMountIdx = chatCode.indexOf('onMount(async () => {');
		expect(onMountIdx).toBeGreaterThan(-1);
		const onMountBody = chatCode.slice(onMountIdx, onMountIdx + 2000);
		expect(onMountBody).toMatch(/if\s*\(!chatIdProp\)\s*\{\s*toolAutoSelectActive\s*=\s*true;/);
	});

	it('forwards selectedToolIds to outgoing request payload tool_ids', () => {
		const matches = chatRaw.match(
			/tool_ids:\s*selectedToolIds\.length\s*>\s*0\s*\?\s*selectedToolIds\s*:\s*undefined/g
		);
		expect(matches?.length ?? 0).toBeGreaterThanOrEqual(2);
	});
	it('initNewChat activates auto-select and ignores ?tools= / ?tool-ids= in the address', async () => {
		const { state, build } = createChatHarness({
			toolAutoSelectActive: false
		});
		const initNewChat = build('initNewChat');

		await initNewChat({ fresh: true });
		expect(state.toolAutoSelectActive).toBe(true);
		expect(state.toolSelectionTouched).toBe(false);

		await state.setToolIds();
		expect(state.selectedToolIds).toEqual([WEBOBSIDIAN_VAULT_TOOL_ID]);

		// a link must not attach tools to the chat behind the person's back
		for (const param of ['tools', 'tool-ids']) {
			const url = new URL(`https://halo.example/?${param}=${OTHER_TOOL.id}`);
			const { state: urlState, build: urlBuild } = createChatHarness({
				window: { location: url },
				$page: { url, state: {} },
				toolAutoSelectActive: false
			});
			await urlBuild('initNewChat')({ fresh: true });
			expect(urlState.toolAutoSelectActive).toBe(true);
			expect(urlState.toolSelectionTouched).toBe(false);
			expect(urlState.selectedToolIds).toEqual([]);

			await urlState.setToolIds();
			expect(urlState.selectedToolIds).toEqual([WEBOBSIDIAN_VAULT_TOOL_ID]);
		}
	});

	it('requestChatLoad and loadChat disable auto-select for existing chats (even without composer_state)', async () => {
		const { state, build } = createChatHarness({
			chatIdProp: 'existing-chat',
			$chatId: 'existing-chat',
			toolAutoSelectActive: true,
			selectedToolIds: [WEBOBSIDIAN_VAULT_TOOL_ID],
			getChatById: vi.fn(async () => ({
				id: 'existing-chat',
				chat: {
					title: 'Old chat',
					models: [GPT_CHAT.id],
					history: { messages: {}, currentId: null }
					// intentionally no composer_state
				}
			}))
		});
		state.applyComposerState = build('applyComposerState');
		state.loadChat = build('loadChat');
		const requestChatLoad = build('requestChatLoad');

		requestChatLoad('existing-chat');
		// Immediately during loading: loading=true, toolAutoSelectActive=false
		expect(state.loading).toBe(true);
		expect(state.toolAutoSelectActive).toBe(false);

		await vi.waitFor(() => expect(state.loading).toBe(false));
		expect(state.toolAutoSelectActive).toBe(false);
		expect(state.hasPersistedComposerState).toBe(false);

		// Post-load setToolIds must not inject vault into an existing chat
		await state.setToolIds();
		expect(state.selectedToolIds).toEqual([]);

		// Switching models inside the existing chat still does not auto-add vault
		state.selectedModels = [CLAUDE_CHAT.id];
		await state.setToolIds();
		expect(state.selectedToolIds).toEqual([]);
	});

	it('loadChat defensively clears toolAutoSelectActive even if invoked directly', async () => {
		const { state, build } = createChatHarness({
			chatIdProp: 'direct-chat',
			toolAutoSelectActive: true,
			getChatById: vi.fn(async () => ({
				id: 'direct-chat',
				chat: {
					title: 'Direct chat',
					models: [GPT_CHAT.id],
					history: { messages: {}, currentId: null }
				}
			}))
		});
		state.applyComposerState = build('applyComposerState');
		const loaded = await build('loadChat')('direct-chat', state.activeChatLoadToken);

		expect(loaded).toBe(true);
		expect(state.toolAutoSelectActive).toBe(false);
	});
});

describe('Chat.svelte compiled reactive dependencies for setToolIds', () => {
	it('tracks all inputs affecting auto-tool resolution in $$self.$$.dirty', () => {
		const { js } = compile(chatCode, { filename: chatFilename, generate: 'dom' });
		const update = js.code.slice(js.code.indexOf('$$self.$$.update = () =>'));
		const call = update.search(/^\s*setToolIds\(\);$/m);
		expect(call).toBeGreaterThan(-1);

		const guard = update
			.slice(update.lastIndexOf('if ($$self.$$.dirty', call), call)
			.split('\n')[0];
		const dependencies = [...guard.matchAll(/\/\*([^*]*)\*\//g)].flatMap(([, names]) =>
			names.split(',').map((name) => name.trim())
		);

		expect(dependencies).toEqual(
			expect.arrayContaining([
				'$tools',
				'atSelectedModel',
				'selectedModels',
				'modelsMap',
				'multiModelDiscussionEnabled',
				'hermesOptions',
				'toolAutoSelectActive',
				'hasPersistedComposerState',
				'toolSelectionTouched',
				'loading',
				'$config'
			])
		);
	});
});

describe('InputMenu.svelte tool switch synchronization', () => {
	it('reads selectedToolIds.includes(toolId) directly in Switch and toggleToolEnabled', () => {
		expect(inputMenuRaw).toContain('state={selectedToolIds.includes(toolId)}');
		expect(inputMenuRaw).toContain(
			'const nextEnabled = enabled ?? !selectedToolIds.includes(toolId);'
		);
		expect(inputMenuRaw).not.toContain('state={tools[toolId].enabled}');
		expect(inputMenuRaw).not.toContain('const nextEnabled = enabled ?? !tools?.[toolId]?.enabled;');
	});

	it('toggles based on selectedToolIds even when cached tools[id].enabled is stale', () => {
		const context = {
			tools: {
				[WEBOBSIDIAN_VAULT_TOOL_ID]: {
					name: VAULT_TOOL.name,
					enabled: true // stale cache from before model switch
				}
			},
			selectedToolIds: [] as string[], // auto-cleared after switching to Hermes
			toolSelectionTouched: false
		};
		const toggleToolEnabled = new Function(
			'context',
			`with (context) { ${inputMenuFunctionOf('toggleToolEnabled')}; return toggleToolEnabled; }`
		)(context);

		// Clicking row toggles from current selectedToolIds (false -> true), not stale cache (true -> false)
		toggleToolEnabled(WEBOBSIDIAN_VAULT_TOOL_ID);
		expect(context.selectedToolIds).toEqual([WEBOBSIDIAN_VAULT_TOOL_ID]);
		expect(context.tools[WEBOBSIDIAN_VAULT_TOOL_ID].enabled).toBe(true);
		expect(context.toolSelectionTouched).toBe(true);

		// Stale cache says false while selectedToolIds actually contains vault -> clicking row disables it
		context.tools[WEBOBSIDIAN_VAULT_TOOL_ID].enabled = false;
		context.toolSelectionTouched = false;
		toggleToolEnabled(WEBOBSIDIAN_VAULT_TOOL_ID);
		expect(context.selectedToolIds).toEqual([]);
		expect(context.tools[WEBOBSIDIAN_VAULT_TOOL_ID].enabled).toBe(false);
		expect(context.toolSelectionTouched).toBe(true);
	});
});
