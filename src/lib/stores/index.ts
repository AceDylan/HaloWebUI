import type { HermesBackgroundRun } from '$lib/apis/hermes';
import type { ImageTemplate } from '$lib/utils/image-templates';
import { APP_NAME } from '$lib/constants';
import { type Readable, type Writable, readable, writable } from 'svelte/store';
import type { ModelConfig } from '$lib/apis';
import type { Banner } from '$lib/types';
import type { Socket } from 'socket.io-client';
import type { HtmlVisualMode } from '$lib/utils/html-visual-mode';


// Backend
export const WEBUI_NAME = writable(APP_NAME);
export const config: Writable<Config | undefined> = writable(undefined);
export const user: Writable<SessionUser | undefined> = writable(undefined);

// Electron App
export const isApp = writable(false);
export const appInfo = writable(null);
export const appData = writable(null);

// Frontend
export const MODEL_DOWNLOAD_POOL = writable({});

export const mobile = writable(false);

export const socket: Writable<null | Socket> = writable(null);
export const activeUserIds: Writable<null | string[]> = writable(null);
export const USAGE_POOL: Writable<null | string[]> = writable(null);

export const theme = writable('system');

// emoji short code → its image name, for channel reactions. The table (emoji-shortcodes.json)
// loads with the first page that shows one, not with every page.
export const shortCodesToEmojis: Readable<Record<string, string>> = readable<Record<string, string>>(
	{},
	(set) => {
		let live = true;
		import('$lib/emoji-shortcodes.json')
			.then(({ default: codes }) => {
				if (!live) return;
				set(
					Object.entries(codes as Record<string, string | string[]>).reduce<Record<string, string>>(
						(acc, [key, value]) => {
							if (typeof value === 'string') {
								acc[value] = key;
							} else {
								for (const v of value) {
									acc[v] = key;
								}
							}
							return acc;
						},
						{}
					)
				);
			})
			.catch((error) => console.warn('[halo] emoji short codes did not load', error));
		return () => {
			live = false;
		};
	}
);

export const TTSWorker = writable(null);

export const chatId = writable('');
export const chatTitle = writable('');

export type NewChatRequestSource = 'sidebar' | 'navbar' | 'brand' | 'fallback';
export type NewChatRequest = {
	id: string;
	fresh?: boolean;
	source?: NewChatRequestSource;
	// 在此分组新建对话: the chat is filed in this folder and starts with its project's model.
	folderId?: string;
};

export const newChatRequest: Writable<NewChatRequest | null> = writable(null);

export const requestNewChat = (options: Omit<NewChatRequest, 'id'> = {}) => {
	const request = {
		id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`,
		...options
	};

	newChatRequest.set(request);
	return request;
};

// Chat IDs currently generating responses (for sidebar activity indicators)
export const activeChatIds: Writable<Set<string>> = writable(new Set());
// Chats whose hermes run finished and has not been opened since (sidebar dot)
export const hermesUnreadChatIds: Writable<Set<string>> = writable(new Set());
// Background runners (reclaude / codex / agy) a chat launched, from their own
// progress reports: the sidebar lists them, the chat shows a banner.
export const hermesBackgroundRuns: Writable<HermesBackgroundRun[]> = writable([]);
// 旁聊: the background run whose side chat is open beside its chat (RunnerSideChat.svelte)
export const runnerSideChat: Writable<{ run_id: string; agent: string; chat_id: string } | null> =
	writable(null);
// Everything else at work for the user (same poll): a chat writing its reply or
// drawing, 精答, 讨论台, 协作台, 自动分流, the image studio. 运行中 lists them.
export const workActivity: Writable<
	{
		kind: 'chat' | 'image' | 'video' | 'answer' | 'discuss' | 'team' | 'auto';
		id: string;
		chat_id: string | null;
		title: string | null;
		href: string;
		started_at: number;
		state: 'running' | 'waiting';
		note?: string | null;
	}[]
> = writable([]);
// The signed-in user's hermes runs executing right now (sidebar poll); the
// composer reads it to know a reply is steerable or blocked on an approval.
export const hermesActiveRuns: Writable<
	{
		chat_id: string;
		message_id: string;
		run_id: string;
		started_at: number;
		steers: number;
		title: string | null;
		awaiting_approval?: boolean;
		approval?: {
			request_id?: string;
			command?: string;
			description?: string;
			since?: number;
		} | null;
	}[]
> = writable([]);

export const channels = writable([]);
export const chats = writable(null);
export const pinnedChats = writable([]);
export const chatListRefreshRevision = writable(0);
export const chatListRefreshTarget = writable<{
	id: string;
	title: string;
	updated_at: number;
	created_at: number;
	assistant_id?: string | null;
	folder_id?: string | null;
} | null>(null);
export const tags = writable([]);
export const folders = writable([]);
export const selectedFolder = writable(null);
export const selectedAssistantScene = writable(null);

export const models: Writable<Model[]> = writable([]);
export const modelsStatus: Writable<'idle' | 'loading' | 'ready' | 'error'> = writable('idle');
export const modelsError: Writable<string | null> = writable(null);

export const prompts: Writable<null | Prompt[]> = writable(null);
// Image-studio prompt templates (Workspace → Images → Prompts), offered as the
// composer's quick commands while a chat is in image mode. `null` = not loaded.
export const imageStudioTemplates: Writable<null | ImageTemplate[]> = writable(null);
export const skills: Writable<any[]> = writable([]);
export const knowledge: Writable<null | Document[]> = writable(null);
export const tools = writable(null);
export const functions = writable(null);

export const toolServers = writable([]);

export const banners: Writable<Banner[]> = writable([]);

export const settings: Writable<Settings> = writable({});
export const settingsRevision = writable(0);

// Cached configs to avoid repeated API calls
export const ollamaConfigCache = writable(null);
export const openaiConfigCache = writable(null);
export const geminiConfigCache = writable(null);
export const grokConfigCache = writable(null);
export const anthropicConfigCache = writable(null);
export const connectionsConfigCache = writable(null);

export const showSidebar = writable(false);
export const showArchivedChats = writable(false);
export const showChatHistory = writable(false);
export const showHermesSessions = writable(false);
export const showTaskInbox = writable(false);
export const showOfficialQuotas = writable(false);
export const showChangelog = writable(false);

export const showControls = writable(false);
export const showOverview = writable(false);
// A citation opened beside the chat (desktop side pane) instead of in a dialog.
export type CitationPaneState = {
	citation: Record<string, unknown>;
	claim: string;
	showPercentage: boolean;
	showRelevance: boolean;
};
export const citationPane: Writable<CitationPaneState | null> = writable(null);
// The chat's side pane can show it (a chat page at desktop width).
export const citationPaneAvailable = writable(false);
export const overviewFocusedMessageId: Writable<string | null> = writable(null);
// Open a chat at one message (a search hit, a bookmark): set before navigating;
// Chat.svelte scrolls to it once that chat is on screen, then clears it.
export const pendingMessageReveal: Writable<{ chatId: string; messageId: string } | null> =
	writable(null);
// 收藏: the kept replies of the chat on screen (the marks on its replies).
export const chatBookmarkIds: Writable<{ chatId: string; ids: Set<string> }> = writable({
	chatId: '',
	ids: new Set()
});
export const showBookmarks = writable(false);
// Whether there is anything under 收藏: the avatar menu lists 收藏 only when there is ('unknown'
// until the menu asks, as it opens). Keeping a reply makes it 'some'; dropping one makes it
// 'unknown' again (asked next time), and the 收藏 dialog says 'none' when its list runs out.
export const bookmarksState: Writable<'unknown' | 'some' | 'none'> = writable('unknown');
// ⌘K / Ctrl+K: places, chats and models in one search (layout/CommandPalette.svelte)
export const showCommandPalette = writable(false);
export const showArtifacts = writable(false);
export const showCallOverlay = writable(false);
// 实时语音（Gemini Live）浮层：输入框的实时语音按钮打开，Chat.svelte 挂载 LiveVoice。
export const showLiveVoice = writable(false);
export const artifactAutoOpenDismissedMessageId: Writable<string | null> = writable(null);
export const artifactPreviewTarget: Writable<{
	messageId?: string;
	type?: 'svg' | 'iframe';
	content?: string;
} | null> = writable(null);

export const temporaryChatEnabled = writable(false);
export const scrollPaginationEnabled = writable(false);
export const currentChatPage = writable(1);

export const isLastActiveTab = writable(true);
export const playingNotificationSound = writable(false);

export type Model = ProviderModel | OllamaModel;

export type NativeWebSearchSupport = {
	status: 'supported' | 'unknown' | 'unsupported';
	reason?: string;
	source?: string;
	provider?: string;
	official?: boolean;
	configured?: boolean | null;
	supported?: boolean;
	can_attempt?: boolean;
	connection_name?: string;
	effective_scope?: string;
	connection_support?: {
		status?: 'supported' | 'unknown' | 'unsupported';
		reason?: string;
		source?: string;
		provider?: string;
		official?: boolean;
		configured?: boolean | null;
		supported?: boolean;
		can_attempt?: boolean;
		connection_name?: string;
	};
	model_rule?: {
		status?: 'supported' | 'unknown' | 'unsupported';
		reason?: string;
		source?: string;
		match_type?: string;
		match_value?: string;
		matched_on?: string;
	};
};

type BaseModel = {
	id: string;
	selection_id?: string;
	model_id?: string;
	original_id?: string;
	model_ref?: Record<string, unknown>;
	legacy_ids?: string[];
	name: string;
	info?: ModelConfig;
	owned_by: 'ollama' | 'openai' | 'google' | 'gemini' | 'anthropic' | 'claude';
	native_web_search_supported?: boolean;
	native_web_search_support?: NativeWebSearchSupport;
	pipe?: {
		type?: string;
	};
	has_user_valves?: boolean;
};

export interface ProviderModel extends BaseModel {
	owned_by: 'openai' | 'google' | 'gemini' | 'anthropic' | 'claude';
	external: boolean;
	source?: string;
}

export interface OllamaModel extends BaseModel {
	owned_by: 'ollama';
	details: OllamaModelDetails;
	size: number;
	description: string;
	model: string;
	modified_at: string;
	digest: string;
	ollama?: {
		name?: string;
		model?: string;
		modified_at: string;
		size?: number;
		digest?: string;
		details?: {
			parent_model?: string;
			format?: string;
			family?: string;
			families?: string[];
			parameter_size?: string;
			quantization_level?: string;
		};
		urls?: number[];
	};
}

type OllamaModelDetails = {
	parent_model: string;
	format: string;
	family: string;
	families: string[] | null;
	parameter_size: string;
	quantization_level: string;
};

type Settings = {
	chatPromptOrder?: string[];
	imagePromptOrder?: string[];
	models?: string[];
	pinnedModels?: string[];
	modelSelectorTagOrder?: string[];
	backgroundImageUrl?: string | null;
	conversationMode?: boolean;
	speechAutoSend?: boolean;
	responseAutoPlayback?: boolean;
	responseAutoCopy?: boolean;
	responseHtmlFormat?: boolean;
	audio?: AudioSettings;
	showUsername?: boolean;
	highContrastMode?: boolean;
	// Accent preset (utils/appearance-accent.ts): ion (default), cyan, violet, teal, rose.
	accentColor?: string;
	showChatTitleInTab?: boolean;
	showFeaturedAssistantsOnHome?: boolean;
	/** Models on the new-chat orbit, core included (utils/model-deck modelDeckSize). */
	modelOrbitCount?: number;
	notificationEnabled?: boolean;
	notificationSound?: boolean;
	notificationSoundAlways?: boolean;
	title?: TitleSettings;
	autoTags?: boolean;
	autoFollowUps?: boolean;
	detectArtifacts?: boolean;
	svgPreviewAutoOpen?: boolean;
	htmlVisualArtifacts?: HtmlVisualMode;
	hideHtmlArtifactCodeBlocks?: boolean;
	splitLargeChunks?: boolean;
	splitLargeDeltas?: boolean;
	chatDirection?: 'LTR' | 'RTL' | 'auto';
	landingPageMode?: string;
	chatBubble?: boolean;
	widescreenMode?: boolean;
	showUpdateToast?: boolean;
	showChangelog?: boolean;
	showEmojiInCall?: boolean;
	voiceInterruption?: boolean;
	hapticFeedback?: boolean;
	textScale?: number | null;
	highlighterTheme?: string;
	enableMessageQueue?: boolean;
	mermaidTheme?: string;
	temporaryChatByDefault?: boolean;
	/** Collapsed sidebar rail expands as an overlay while the pointer rests on it. */
	sidebarPeekOnHover?: boolean;
	scifiEffects?: boolean;
	/** The games' touches on HaloWebUI's own pages (components/orbit/on.ts); on unless turned off. */
	playLayer?: boolean;
	/** Per-user opt-in: archive chats idle for `days` days (see utils/chat_auto_archive.py). */
	chatAutoArchive?: { enabled?: boolean; days?: number; testChats?: boolean };
	newChatInheritsPreviousState?: boolean;
	chatFadeStreamingText?: boolean;
	transitionMode?: 'none' | 'fadeIn' | 'smooth';
	enableAutoScrollOnStreaming?: boolean;
	insertSuggestionPrompt?: boolean;
	keepFollowUpPrompts?: boolean;
	insertFollowUpPrompt?: boolean;
	regenerateMenu?: boolean;
	collapseCodeBlocks?: boolean;
	collapseHistoricalLongResponses?: boolean;
	showInlineCitations?: boolean;
	showMessageOutline?: boolean;
	showFormulaQuickCopyButton?: boolean;
	expandDetails?: boolean;
	renderMarkdownInPreviews?: boolean;
	displayMultiModelResponsesInTabs?: boolean;
	scrollOnBranchChange?: boolean;
	stylizedPdfExport?: boolean;
	showFloatingActionButtons?: boolean;
	/** The model picked for each button over a selection, by the button's id. */
	selectionModels?: Record<string, string>;
	memory?: boolean;
	floatingActionButtons?:
		| {
				id: string;
				label: string;
				input: boolean;
				prompt: string;
		  }[]
		| null;
	richTextInput?: boolean;
	promptAutocomplete?: boolean;
	showFormattingToolbar?: boolean;
	insertPromptAsRichText?: boolean;
	ctrlEnterToSend?: boolean;
	copyFormatted?: boolean;
	copyFormattedUserSet?: boolean;
	largeTextAsFile?: boolean;
	webSearch?: null | 'always';
	webSearchMode?: 'off' | 'halo' | 'native' | 'auto';
	userLocation?: boolean;
	/** @deprecated Legacy values are ignored; untrusted previews always use the strict sandbox. */
	iframeSandboxAllowSameOrigin?: boolean;
	iframeSandboxAllowForms?: boolean;
	imageCompression?: boolean;
	imageCompressionSize?: {
		width: string;
		height: string;
	};
	imageCompressionInChannels?: boolean;

	system?: string;
	requestFormat?: string;
	keepAlive?: string;
	seed?: number;
	temperature?: string;
	repeat_penalty?: string;
	top_k?: string;
	top_p?: string;
	num_ctx?: string;
	num_batch?: string;
	num_keep?: string;
	options?: ModelOptions;
};

type ModelOptions = {
	stop?: boolean;
};

type AudioSettings = {
	STTEngine?: string;
	TTSEngine?: string;
	speaker?: string;
	model?: string;
	nonLocalVoices?: boolean;
	stt?: {
		engine?: string;
		language?: string;
	};
	tts?: {
		engine?: string;
		voice?: string;
		defaultVoice?: string;
		playbackRate?: number;
		nonLocalVoices?: boolean;
		modelVoices?: Record<string, string>;
		engineConfig?: {
			dtype?: string;
			[key: string]: unknown;
		};
	};
};

type TitleSettings = {
	auto?: boolean;
	model?: string;
	modelExternal?: string;
	prompt?: string;
};

type Prompt = {
	id?: string;
	name?: string;
	tags?: string[] | null;
	is_active?: boolean | null;
	command: string;
	user_id: string;
	title: string;
	content: string;
	timestamp: number;
	data?: {
		files?: string[];
		dispatch?: string;
		source?: { chat_id?: string; message_id?: string };
		migrated_from?: string;
		[key: string]: unknown;
	} | null;
	attachments?: {
		id: string;
		name: string;
		original: string;
		size?: number | null;
		mime?: string;
	}[];
	missing_file_count?: number;
	access_control?: Record<string, unknown> | null;
};

type Document = {
	collection_name: string;
	filename: string;
	name: string;
	title: string;
};

export type Config = {
	status: boolean;
	name: string;
	version: string;
	default_locale: string;
	default_models: string;
	default_prompt_suggestions: PromptSuggestion[];
	audio?: {
		use_hermes_config?: boolean;
		tts?: {
			engine?: string;
			voice?: string;
			split_on?: string;
		};
		stt?: {
			engine?: string;
		};
	};
	hermes_agent_model_ids?: string[];
	/** The Bookmark Hub allowed to frame this page (signed-in users only). */
	hub_origin?: string;
	/** Host path of the Hub's note vault (HUB_VAULT_ROOT); note paths under it open in the Hub. */
	hub_vault_root?: string;
	features: {
		auth: boolean;
		auth_trusted_header: boolean;
		enable_api_key: boolean;
		enable_signup: boolean;
		enable_login_form: boolean;
		enable_web_search?: boolean;
		enable_halo_web_search?: boolean;
		enable_agent_teams?: boolean;
		web_search_engine?: string;
		enable_native_web_search?: boolean;
		default_web_search_mode?: 'off' | 'halo' | 'native' | 'auto';
		enable_google_drive_integration: boolean;
		enable_onedrive_integration: boolean;
		enable_image_generation: boolean;
		enable_admin_export: boolean;
		enable_admin_chat_access: boolean;
		enable_community_sharing: boolean;
		enable_autocomplete_generation: boolean;
		enable_tags_generation?: boolean;
		// 实时语音（Gemini Live）：服务器配了 GEMINI_LIVE_API_KEY 才为 true
		enable_live_voice?: boolean;
		// 看图兜底: a 看图模型 describes images for models that cannot read them.
		vision_fallback?: boolean;
	};
	oauth: {
		providers: {
			[key: string]: string;
		};
	};
};

type PromptSuggestion = {
	content: string;
	title: [string, string];
};

type SessionUser = {
	id: string;
	email: string;
	name: string;
	role: string;
	profile_image_url: string;
	permissions?: {
		chat?: {
			temporary?: boolean;
			stt?: boolean;
			tts?: boolean;
			[key: string]: unknown;
		};
		[key: string]: unknown;
	};
};
