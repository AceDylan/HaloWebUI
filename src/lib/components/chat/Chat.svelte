<script lang="ts">
	import { v4 as uuidv4 } from 'uuid';
	import { toast } from 'svelte-sonner';
	import { createChatStop, type StopNotice } from './chat-stop';
	import StopConfirmNotice from './StopConfirmNotice.svelte';
	import { formatError } from '$lib/utils/format-error';
	import { PaneGroup, Pane, PaneResizer } from 'paneforge';

	import { getContext, onDestroy, onMount, setContext, tick } from 'svelte';
	const i18n: Writable<i18nType> = getContext('i18n');

	import { goto, replaceState, afterNavigate } from '$app/navigation';
	import { page } from '$app/stores';
	import {
		CHAT_IMAGE_MEMORY_KEY,
		chatImageMemoryFromOptions,
		parseChatImageMemory,
		type ImageTemplateConfig
	} from '$lib/utils/image-templates';
	import {
		createChatSync,
		createEventDeduplicator,
		isChatGone,
		reconcileChatHistory,
		subscribeChatSync
	} from '$lib/utils/live-chat-sync';

	import { get, writable, type Unsubscriber, type Writable } from 'svelte/store';
	import type { i18n as i18nType } from 'i18next';
	import { WEBUI_BASE_URL, WEBUI_API_BASE_URL } from '$lib/constants';
	import {
		CHAT_EDIT_IMAGE_EVENT,
		chatImageFileFromHandoff,
		takeChatImageHandoff,
		type ChatEditImageDetail
	} from '$lib/utils/image-handoff';

	import {
		chatId,
		chatListRefreshRevision,
		chatListRefreshTarget,
		chats,
		config,
		hermesActiveRuns,
		type Model,
		models,
		modelsStatus,
		tags as allTags,
		settings,
		showSidebar,
		WEBUI_NAME,
		banners,
		user,
		socket,
		showControls,
		showCallOverlay,
		showLiveVoice,
		currentChatPage,
		temporaryChatEnabled,
		mobile,
		showOverview,
		chatTitle,
		showArtifacts,
		citationPane,
		tools,
		skills as skillsStore,
		toolServers,
		activeChatIds,
		overviewFocusedMessageId,
		pendingMessageReveal,
		newChatRequest,
		selectedAssistantScene
	} from '$lib/stores';
	import {
		convertMessagesToHistory,
		copyToClipboard,
		getMessageContentParts,
		createMessagesList,
		extractSentencesForAudio,
		promptTemplate,
		splitStream,
		sleep,
		removeDetails,
		getPromptVariables,
		processDetails
	} from '$lib/utils';
	import {
		createEmptySelectionThreads,
		normalizeSelectionThreads,
		type PersistedSelectionThreads
	} from '$lib/utils/selection-threads';
	import { refreshHermesActivitySoon } from '$lib/utils/hermes-activity';
	import {
		isHermesSessionId,
		refreshHermesSessionOnReturn,
		resolveHermesSessionChat
	} from '$lib/utils/hermes-session-link';
	import { sourcesHistoryNote } from '$lib/utils/citations';
	import { getModelChatDisplayName } from '$lib/utils/model-display';
	import { createComposerStatePersister } from '$lib/utils/composer-state-persist';
	import { getAnthropicEffortSteps } from '$lib/utils/anthropic-thinking';
	import {
		buildModelIdentityLookup,
		getModelRef,
		getModelSelectionId,
		resolveModelSelectionId
	} from '$lib/utils/model-identity';
	import { hasNoModels, noModelsMessage } from '$lib/utils/no-models';
	import {
		buildModelSelectionHint,
		resolveAvailableChatModelSelectionValues,
		resolveChatModelSelection,
		resolveChatModelSelections,
		type ChatModelResolution
	} from '$lib/utils/chat-model-recovery';
	import {
		type ChatAssistantSnapshot,
		PENDING_ASSISTANT_STORAGE_KEY,
		toChatAssistantSnapshot
	} from '$lib/utils/chat-assistants';
	import {
		getTemporaryChatAccess,
		getTemporaryChatNavigationPath,
		persistTemporaryChatOverride,
		resolveTemporaryChatEnabled
	} from '$lib/utils/temporary-chat';
	import {
		normalizeWebSearchMode,
		normalizeWebSearchModeSource,
		type WebSearchMode,
		type WebSearchModeSource
	} from '$lib/utils/web-search-mode';
	import { getFunctionPipeRootId } from '$lib/utils/image-generation';
	import { isDedicatedImageGenerationChatModel, pickChatImageModel } from '$lib/utils/chat-image-mode';
	import { resolveAutoToolIds, type AutoToolModelLike } from '$lib/utils/auto-tools';
	import {
		getModelWebSearchPreference,
		resolveModelBuiltinWebSearchState
	} from '$lib/utils/model-web-search-preference';
	import { applyUserSettingsSnapshot } from '$lib/utils/user-settings';
	import { hasRenderableChatHistory } from '$lib/utils/chat-history-state';
	import {
		buildWebSearchModeOptions,
		resolveConfiguredDefaultWebSearchMode
	} from '$lib/utils/native-web-search';
	import { hasVisibleMessageFiles as messageHasVisibleFiles } from '$lib/utils/chat-message-errors';
	import {
		appendReferenceFilesToRequestHistory,
		buildImageDataUrl,
		buildModelImageRequestUrl,
		extractChatImageFileId,
		getImageGenerationReferenceKey,
		getLatestImageGenerationReferenceFiles,
		getMessageImageReferences,
		historyHasInlineDataImages,
		isInlineDataImageUrl,
		mergeMessageFiles,
		normalizeInputFileForMessage,
		sanitizeImageFileRef
	} from '$lib/utils/chat-message-files';
	import {
		MODEL_CONNECTION_AMBIGUOUS_CODE,
		getChatModelSelectionHints,
		getMessageModelIndex,
		getModelDefaultReasoningEffort,
		getModelRequestId,
		getModelResolutionDetail,
		getUniqueModelIds,
		isBlockingModelResolution,
		normalizeReasoningEffortValue,
		normalizeThinkingTokenValue
	} from '$lib/utils/chat-model-request';
	import {
		arraysEqual,
		extractSkillIdsFromText,
		stripSkillTagsFromText
	} from '$lib/utils/chat-skill-tags';
	import {
		buildOpenAIErrorReasons,
		buildOpenAIErrorSuggestion,
		extractOpenAIErrorEvidence,
		extractOpenAIErrorMessage,
		extractOpenAIErrorStatus,
		inferOpenAIErrorFamily
	} from '$lib/utils/chat-openai-errors';
	import { countUserTurns, shouldRequestTitleGeneration } from '$lib/utils/chat-title-generation';
	import { serializeHtmlVisualMode } from '$lib/utils/html-visual-mode';

	import { generateChatCompletion } from '$lib/apis/ollama';
	import {
		addTagById,
		branchChatById,
		createNewChat,
		deleteTagById,
		deleteTagsById,
		getAllTags,
		getChatById,
		getChatContextById,
		getChatList,
		updateChatById,
		updateChatComposerStateById
	} from '$lib/apis/chats';
	import { getFolderById } from '$lib/apis/folders';
	import { getModelById as getWorkspaceModelById } from '$lib/apis/models';
	import { generateOpenAIChatCompletion } from '$lib/apis/openai';
	import { processWeb, processWebSearch, processYoutubeVideo } from '$lib/apis/retrieval';
	import { createOpenAITextStream } from '$lib/apis/streaming';
	import { queryMemory } from '$lib/apis/memories';
	import { formatMemoryContext } from '$lib/utils/memory-context';
	import { uploadFile } from '$lib/apis/files';
	import { getAndUpdateUserLocation, getUserSettings } from '$lib/apis/users';
	import {
		chatCompleted,
		generateQueries,
		chatAction,
		generateMoACompletion,
		stopTask,
		createChatHandoff
	} from '$lib/apis';
	import {
		computeContextUsage,
		resolveContextWindow,
		type ContextUsage
	} from '$lib/utils/context-usage';
	import { getTools } from '$lib/apis/tools';
	import { getSkills } from '$lib/apis/skills';
	import ConversationDirectory from './ConversationDirectory.svelte';
	import {
		saved,
		savedEntry,
		saveWork,
		removeWork,
		resolveLegacyTemplate,
		type SavedWork
	} from '$lib/apis/personal';
	import { getPromptById, type PromptRecord } from '$lib/apis/prompts';
	import {
		createCloudDraftController,
		getDeviceId,
		isCloudDraftDismissed,
		markCloudDraftDismissed,
		restoreFilesFromSaved,
		type CloudDraftSnapshot
	} from '$lib/utils/chat-cloud-draft';
	import { normalizeHermesRunOptions } from '$lib/utils/hermes';
	import DiscussionFollowup from './DiscussionFollowup.svelte';
	import { HermesSteerError, steerHermesRun } from '$lib/apis/hermes';
	import { createTeam } from '$lib/apis/teams';
	import { parseWorkCommand, workFileIds, WORK_USAGE } from '$lib/utils/work-command';
	import {
		EMPTY_HERMES_RUN_OPTIONS,
		NEW_CHAT_HERMES_RUN_OPTIONS,
		dispatchForModel,
		findHermesContinuation,
		hermesDispatchToRestore,
		hermesOptionsForMessage,
		hermesOptionsForReply,
		hermesOptionsToKeep,
		hermesRunOptionsForRequest,
		discussionRoomForReply,
		isHermesAgentModel,
		isHermesAgentModelId,
		isHermesRunSteerable,
		isModeDispatch,
		isPortableModeDispatch,
		modeOptionsForMessage,
		modeOptionsForRequest,
		type HermesApprovalRequest,
		type HermesRunOptions
	} from '$lib/utils/hermes';
	import HermesApprovalDialog from './HermesApprovalDialog.svelte';
	import { noticeHermesDownOnSend } from '$lib/stores/hermes-health';
	import { TAB_ACTIVITY_TITLE_PREFIX, tabActivity } from '$lib/utils/tab-activity';
	import { MODELS_ERROR_TOAST_ID, describeModelsError, ensureModels } from '$lib/services/models';
	import { takeLandingPrompt } from '$lib/utils/chat-landing';
	import { chatHandoff, handOff, HANDOFF_PATH, takeHandoff } from '$lib/utils/handoff';
	import {
		cleanUpPerChatOnce,
		createDebouncedStore,
		readStored,
		removeStored,
		writeStored
	} from '$lib/utils/storage';

	import Banner from '../common/Banner.svelte';
	import { captureFirstMessage } from '$lib/utils/transitions/scene';
	import MessageInput from '$lib/components/chat/MessageInput.svelte';
	import MessageQueue from '$lib/components/chat/MessageInput/MessageQueue.svelte';
	import Messages from '$lib/components/chat/Messages.svelte';
	import Navbar from '$lib/components/chat/Navbar.svelte';
	import ChatControls from './ChatControls.svelte';
	import LiveVoice from './LiveVoice.svelte';
	import { stripNonSpoken } from '$lib/utils/speech-text';
	import EventConfirmDialog from '../common/ConfirmDialog.svelte';
	import BackgroundRunnerBanner from './BackgroundRunnerBanner.svelte';
	import AssistantVersionNotice from './AssistantVersionNotice.svelte';
	import ContextHandoffNotice from './ContextHandoffNotice.svelte';
	import Placeholder from './Placeholder.svelte';
	import NotificationToast from '../NotificationToast.svelte';
	import Spinner from '../common/Spinner.svelte';
	import {
		buildIgnoredFailedFilesMessage,
		getFileUploadDiagnostic,
		getLocalizedFileUploadDiagnostic,
		isFailedUploadFile,
		localizeFileUploadError
	} from '$lib/utils/file-upload-errors';
	import { hasUploadingFiles, waitForUploads } from '$lib/utils/send-after-upload';

	const MESSAGE_OUTLINE_IDLE_MS = 900;
	const MESSAGE_OUTLINE_SCROLL_INTENT_WINDOW_MS = 220;
	const MESSAGE_OUTLINE_SCROLLBAR_DRAG_PRIME_MS = 1400;
	const MESSAGE_OUTLINE_SCROLL_KEYS = new Set([
		'ArrowUp',
		'ArrowDown',
		'PageUp',
		'PageDown',
		'Home',
		'End',
		' ',
		'Spacebar'
	]);

	type MessageOutlineVisibilityContext = {
		scrollVisibleStore: Writable<boolean>;
		reveal: () => void;
	};

	export let chatIdProp = '';

	let loading = false;

	const eventTarget = new EventTarget();
	type PendingGeminiImage = {
		mimeType: string;
		parts: string[];
	};
	const pendingGeminiImages = new Map<string, Map<string, PendingGeminiImage>>();
	const uploadInlineImageForPersistence = async (file: any) => {
		if (!file || typeof file !== 'object' || !isInlineDataImageUrl(file?.url)) {
			return sanitizeImageFileRef(file) ?? structuredClone(file);
		}

		try {
			const response = await fetch(file.url);
			const imageBlob = await response.blob();
			if (!imageBlob || imageBlob.size === 0) {
				return structuredClone(file);
			}

			const mimeType = imageBlob.type || 'image/png';
			const extension = mimeType.split('/').at(1)?.split('+').at(0) || 'png';
			const fileName =
				typeof file?.name === 'string' && file.name
					? file.name
					: `Chat_Image_${Date.now()}.${extension}`;
			const uploadedFile = await uploadFile(
				localStorage.token,
				new File([imageBlob], fileName, { type: mimeType }),
				{ process: false }
			);

			if (!uploadedFile?.id) {
				return structuredClone(file);
			}

			const normalizedRef = sanitizeImageFileRef({
				...file,
				id: uploadedFile.id,
				name: uploadedFile?.meta?.name ?? fileName,
				size: uploadedFile?.meta?.size ?? imageBlob.size,
				content_type: uploadedFile?.meta?.content_type ?? mimeType
			});
			return normalizedRef ? structuredClone(normalizedRef) : structuredClone(file);
		} catch (error) {
			console.error('Failed to normalize inline image before saving chat:', error);
			return structuredClone(file);
		}
	};
	const normalizeHistoryForPersistence = async (historyState) => {
		if (!historyState?.messages || !historyHasInlineDataImages(historyState)) {
			return { history: historyState, changed: false };
		}

		const normalizedHistory = structuredClone(historyState);
		let changed = false;

		for (const [messageId, message] of Object.entries(normalizedHistory.messages ?? {}) as [string, any][]) {
			if (!Array.isArray(message?.files) || message.files.length === 0) {
				continue;
			}

			const normalizedFiles = [];
			let messageChanged = false;

			for (const file of message.files) {
				if (file?.type === 'image') {
					const normalizedFile = await uploadInlineImageForPersistence(file);
					normalizedFiles.push(normalizedFile);
					if (JSON.stringify(normalizedFile) !== JSON.stringify(file)) {
						messageChanged = true;
					}
				} else {
					normalizedFiles.push(structuredClone(file));
				}
			}

			if (messageChanged) {
				normalizedHistory.messages[messageId] = {
					...message,
					files: normalizedFiles
				};
				changed = true;
			}
		}

		return {
			history: changed ? normalizedHistory : historyState,
			changed
		};
	};
	let controlPane;
	let controlPaneComponent;

	let autoScroll = true;
	let processing = '';
	let messagesContainerElement: HTMLDivElement;
	let scrollSentinel: HTMLDivElement;
	let scrollObserver: IntersectionObserver;
	let userHasScrolled = false;
	let isAutoScrolling = false;
	let _scrollResetRafId: number | null = null;
	let _overviewFocusRafId: number | null = null;
	let overviewPinnedMessageId: string | null = null;
	let overviewNavigationInFlight = false;
	let _overviewNavigationTimer: ReturnType<typeof setTimeout> | null = null;
	let messageOutlineHideTimer: ReturnType<typeof setTimeout> | null = null;
	let messageOutlineLastUserIntentAt = 0;
	let messageOutlineScrollbarDragPrimedUntil = 0;
	const messageOutlineVisibleStore = writable(false);

	let navbarElement;

	// hermes command approval: the run is paused until `hermesApprovalCallback`
	// answers the socket call with a choice (once / session / always / deny).
	let showHermesApproval = false;
	let hermesApprovalRequest: HermesApprovalRequest | null = null;
	let hermesApprovalCallback: ((choice: string) => void) | null = null;

	let showEventConfirmation = false;
	let eventConfirmationTitle = '';
	let eventConfirmationMessage = '';
	let eventConfirmationInput = false;
	let eventConfirmationInputPlaceholder = '';
	let eventConfirmationInputValue = '';
	let eventCallback = null;

	let chatIdUnsubscriber: Unsubscriber | undefined;
	// initNewChat 自己清空 $chatId 的那一下置位,让 onChatIdCleared 跳过这次通知。不然「当前开着
	// 一个对话」时点一次「新对话」会把 initNewChat 跑两遍:第二遍还是默认的 fresh=false,把第一遍
	// fresh=true 刚清掉的会话状态又捡回来;地址上若还留着 ?q=,同一个问题就发两遍、建两个对话。
	let clearingChatIdForNewChat = false;
	let selectedAssistantSceneUnsubscriber: Unsubscriber | undefined;
	let showControlsUnsubscriber: Unsubscriber | undefined;
	// `/` ↔ `/c/<id>` destroys this component and builds a new one; anything the async onMount
	// still sets up after that must be undone at once, or the old instance (history and all)
	// stays reachable for as long as the tab is open (the Hub hides its frame, never closes it).
	let chatDestroyed = false;

	let cloudDraftOffer: SavedWork | null = null;
	let cloudDraftOpenKey = '';
	let cloudDraftOpenToken = -1;
	let cloudDraftOpenChatId = '';
	let cloudDraftOpenUserId = '';
	let cloudDraftBlockedToken = -1;
	let initializedChatToken = -1;
	let initializedChatId = '';
	const cloudDraftDeviceId = getDeviceId();
	const cloudDraft = createCloudDraftController({
		deviceId: cloudDraftDeviceId,
		load: (key) => savedEntry('chat', key),
		save: (key, value, expected, options) => saveWork('chat', key, value, expected, options),
		remove: (row) => removeWork('chat', row as SavedWork),
		isDismissed: (key, rev) => isCloudDraftDismissed(key, rev),
		markDismissed: (key, rev) => markCloudDraftDismissed(key, rev),
		onOfferChange: (row) => {
			cloudDraftOffer = row;
		}
	});
	let promptToInsert: { nonce: number; prompt: PromptRecord } | null = null;
	let promptInsertNonce = 0;

	const getCloudDraftSnapshot = (): CloudDraftSnapshot => ({
		text: prompt,
		files,
		models: selectedModels.filter(Boolean),
		dispatch: hermesOptions.dispatch ?? '',
		origin: $chatId || '',
		device: typeof window !== 'undefined' && window.innerWidth < 900 ? '移动设备' : '电脑'
	});

	const applyCloudDraftRow = (row: SavedWork) => {
		if ($temporaryChatEnabled) {
			toast.error('临时对话中无法载入账号草稿');
			return;
		}
		const missingCount = Math.max(0, (row.files?.length ?? 0) - (row.attachments?.length ?? 0));
		if (row.models?.length) {
			const resolved = resolveAvailableChatModelSelectionValues($models, row.models);
			if (resolved.droppedUnavailable || !resolved.values.length) {
				toast.warning('原模型不可用，已保留当前模型');
			} else {
				selectedModels = resolved.values;
			}
		}
		files = restoreFilesFromSaved(row.attachments ?? []);
		const nextIsHermes = isHermesAgentModelId(
			selectedModels?.[0],
			$config?.hermes_agent_model_ids
		);
		const normalizedDispatch = normalizeHermesRunOptions({ dispatch: row.dispatch }).dispatch;
		const usableDispatch = normalizedDispatch
			? dispatchForModel(normalizedDispatch, nextIsHermes)
			: '';
		if (row.dispatch && !usableDispatch) {
			toast.info('当前模型不支持该执行方式，已保留当前方式');
		} else if (usableDispatch) {
			hermesOptions = { ...hermesOptions, dispatch: usableDispatch };
		} else {
			hermesOptions = normalizeHermesRunOptions({ ...hermesOptions, dispatch: '' });
		}
		prompt = [
			row.directory ? '工作目录：' + row.directory : '',
			row.text,
			row.delivery ? '交付要求：' + row.delivery : ''
		]
			.filter(Boolean)
			.join('\n');
		if (missingCount > 0) {
			toast.warning(`有 ${missingCount} 个附件已失效，已跳过并恢复其余内容`);
		}
		cloudDraft.apply(row, getCloudDraftSnapshot());
	};

	const loadPromptToInsert = async (promptId: string) => {
		const id = $chatId;
		const token = activeChatLoadToken;
		try {
			const loaded = await getPromptById(localStorage.token, promptId);
			if (chatDestroyed || id !== $chatId || token !== activeChatLoadToken) return;
			if (!loaded) {
				toast.error('未找到该提示词或无权访问');
				return;
			}
			promptToInsert = { nonce: ++promptInsertNonce, prompt: loaded };
		} catch {
			if (!chatDestroyed) toast.error('未找到该提示词或无权访问');
		}
	};

	async function checkLandingDraftAndPrompt() {
		if (typeof window === 'undefined') return;
		const url = new URL(window.location.href);
		const usePromptId = url.searchParams.get('usePrompt');
		if (usePromptId) {
			url.searchParams.delete('usePrompt');
			replaceState(url.pathname + url.search + url.hash, $page.state);
			await loadPromptToInsert(usePromptId);
			return;
		}
		const category = url.searchParams.get('resume');
		const key = url.searchParams.get('entry');
		if (!key || (category !== 'template' && category !== 'chat')) return;
		url.searchParams.delete('resume');
		url.searchParams.delete('entry');
		replaceState(url.pathname + url.search + url.hash, $page.state);
		if (category === 'template') {
			const id = $chatId;
			const token = activeChatLoadToken;
			try {
				const resolved = await resolveLegacyTemplate(key);
				if (chatDestroyed || id !== $chatId || token !== activeChatLoadToken) return;
				if (resolved?.prompt_id) {
					await loadPromptToInsert(resolved.prompt_id);
				} else {
					toast.error('原模板已不存在或无权访问');
				}
			} catch {
				if (!chatDestroyed && token === activeChatLoadToken) {
					toast.error('原模板加载失败，请到提示词列表查看');
				}
			}
			return;
		}
		if ($temporaryChatEnabled) return;
		const id = $chatId;
		const token = activeChatLoadToken;
		try {
			const entry = await savedEntry('chat', key);
			if (chatDestroyed || id !== $chatId || token !== activeChatLoadToken || $temporaryChatEnabled)
				return;
			if (!entry || entry.origin !== id) {
				toast.error('未找到对应的账号草稿');
				return;
			}
			if (prompt.trim() || files.length > 0) {
				cloudDraft.presentOffer(entry);
			} else {
				applyCloudDraftRow(entry);
			}
		} catch {
			if (!chatDestroyed) toast.error('草稿加载失败，可从「文件」中重新打开');
		}
	}

	$: if (initializedChatToken === activeChatLoadToken && initializedChatId && !$chatId) {
		initializedChatToken = -1;
		initializedChatId = '';
		cloudDraftBlockedToken = activeChatLoadToken;
		if (cloudDraftOpenKey) {
			const shouldFlush =
				cloudDraftOpenToken === activeChatLoadToken &&
				cloudDraftOpenUserId === ($user?.id ?? '') &&
				Boolean(cloudDraftOpenChatId) &&
				!$temporaryChatEnabled;
			cloudDraftOpenKey = '';
			cloudDraftOpenToken = -1;
			cloudDraftOpenChatId = '';
			cloudDraftOpenUserId = '';
			void cloudDraft.close({ flush: shouldFlush });
		}
	}

	$: chatLandingReady =
		composerStateSyncReady &&
		!loading &&
		$modelsStatus === 'ready' &&
		initializedChatToken === activeChatLoadToken;

	$: {
		const currentUserId = $user?.id ?? '';
		const currentChatId = $chatId || '';
		const canUseCloudDraft =
			chatLandingReady &&
			!$temporaryChatEnabled &&
			currentChatId !== 'local' &&
			Boolean(currentUserId) &&
			cloudDraftBlockedToken !== activeChatLoadToken;

		if (canUseCloudDraft) {
			const nextOpenKey = `${activeChatLoadToken}:${currentChatId || 'new'}:${currentUserId}`;
			if (nextOpenKey !== cloudDraftOpenKey) {
				const sameToken = cloudDraftOpenToken === activeChatLoadToken;
				const sameUser = cloudDraftOpenUserId === currentUserId;
				const promotingNewChatToId =
					Boolean(cloudDraftOpenKey) &&
					sameToken &&
					sameUser &&
					!cloudDraftOpenChatId &&
					Boolean(currentChatId);

				if (Boolean(cloudDraftOpenKey) && sameToken && !promotingNewChatToId) {
					const shouldFlush = sameUser && Boolean(cloudDraftOpenChatId);
					cloudDraftOpenKey = '';
					cloudDraftOpenToken = -1;
					cloudDraftOpenChatId = '';
					cloudDraftOpenUserId = '';
					cloudDraftBlockedToken = activeChatLoadToken;
					void cloudDraft.close({ flush: shouldFlush });
				} else {
					if (promotingNewChatToId) {
						initializedChatId = currentChatId;
						void cloudDraft.clear();
						void cloudDraft.close({ flush: false });
					} else if (cloudDraftOpenKey) {
						void cloudDraft.close({ flush: false });
					}
					cloudDraftOpenKey = nextOpenKey;
					cloudDraftOpenToken = activeChatLoadToken;
					cloudDraftOpenChatId = currentChatId;
					cloudDraftOpenUserId = currentUserId;
					void cloudDraft.open(currentChatId || 'new', getCloudDraftSnapshot());
				}
			}
		} else if (cloudDraftOpenKey) {
			const leavingChatToEmpty =
				cloudDraftOpenToken === activeChatLoadToken &&
				cloudDraftOpenUserId === currentUserId &&
				Boolean(cloudDraftOpenChatId) &&
				!currentChatId &&
				!$temporaryChatEnabled;
			if (leavingChatToEmpty) {
				cloudDraftBlockedToken = activeChatLoadToken;
			}
			cloudDraftOpenKey = '';
			cloudDraftOpenToken = -1;
			cloudDraftOpenChatId = '';
			cloudDraftOpenUserId = '';
			void cloudDraft.close({ flush: leavingChatToEmpty });
		}
	}

	$: if (
		composerStateSyncReady &&
		cloudDraftOpenKey &&
		cloudDraftOpenToken === activeChatLoadToken &&
		cloudDraftOpenChatId === ($chatId || '') &&
		!$temporaryChatEnabled
	) {
		void [prompt, files, selectedModels, hermesOptions.dispatch];
		cloudDraft.edit(getCloudDraftSnapshot());
	}

	$: if (chatLandingReady) {
		void checkLandingDraftAndPrompt();
	}
	let selectedModels = [''];
	// An unambiguous first visit, never an implicit replacement for an unavailable model.
	$: if (!loading && !chatIdProp && !$chatId && !$selectedAssistantScene &&
		$modelsStatus === 'ready' && $models?.length === 1 && !selectedModels.some(Boolean) &&
		!$settings?.models?.length && !atSelectedModel && !activeAssistant) {
		const only = getModelSelectionId($models[0]);
		if (only) selectedModels = [only];
	}
	let atSelectedModel: Model | undefined;
	let selectedModelIds = [];
	$: selectedModelIds =
		atSelectedModel !== undefined ? [getModelSelectionId(atSelectedModel)] : selectedModels;
	const MULTI_MODEL_DISCUSSION_MAX_MODELS = 5;
	const MULTI_MODEL_DISCUSSION_DEFAULT_ROUNDS = 2;
	const MULTI_MODEL_DISCUSSION_MAX_ROUNDS = 5;
	let multiModelDiscussionEnabled = false;
	let activeAssistant: ChatAssistantSnapshot | null = null;

	const getMultiModelDiscussionRounds = () => {
		const parsed = Number($settings?.multiModelDiscussionRounds ?? MULTI_MODEL_DISCUSSION_DEFAULT_ROUNDS);
		if (!Number.isFinite(parsed)) {
			return MULTI_MODEL_DISCUSSION_DEFAULT_ROUNDS;
		}
		return Math.max(1, Math.min(Math.trunc(parsed), MULTI_MODEL_DISCUSSION_MAX_ROUNDS));
	};

	let selectedToolIds: string[] = [];
	let toolSelectionTouched = false;
	let toolAutoSelectActive = false;
	let selectedSkillIds: string[] = [];
	let skillSelectionTouched = false;
	let imageGenerationEnabled = false;
	type ImageGenerationOptions = {
		model?: string | null;
		model_ref?: Record<string, unknown> | null;
		size?: string | null;
		image_size?: string | null;
		aspect_ratio?: string | null;
		resolution?: string | null;
		n?: number | null;
		negative_prompt?: string | null;
		credential_source?: string | null;
		connection_index?: number | null;
		steps?: number | null;
		background?: string | null;
		quality?: string | null;
		image_route_mode?: string | null;
	};
	let imageGenerationOptions: ImageGenerationOptions = {};
	let webSearchMode: WebSearchMode = 'off';
	let webSearchModeSource: WebSearchModeSource = 'default';
	let codeInterpreterEnabled = false;

	let chat = null;
	let tags = [];

	let history = {
		messages: {},
		currentId: null
	};
	let selectionThreads: PersistedSelectionThreads = createEmptySelectionThreads();
	const selectionThreadsStore = writable<PersistedSelectionThreads>(selectionThreads);
	const expandedSelectionThreadId = writable<string | null>(null);
	let selectionThreadsPersistTimeout: ReturnType<typeof setTimeout> | null = null;
	const composerStatePersister = createComposerStatePersister({
		save: (id, payload) => updateChatComposerStateById(localStorage.token, id, payload as object)
	});
	let pendingChatSave: Promise<void> = Promise.resolve();
	let hasPersistedComposerState = false;
	let composerStateSyncReady = false;
	let lastRequestedChatIdProp = '';
	let activeChatLoadToken = 0;
	let persistedChatSnapshot: any = null;
	let pendingHistorySaves = 0;
	let chatSyncRevision = 0;
	const ownedResponseMessageIds = new Set<string>();
	const acceptChatEvent = createEventDeduplicator();
	let cleanupLiveChatSync: (() => void) | undefined;

	// J-3-01: O(1) model lookup map — rebuilt reactively when $models changes
	let modelsMap: Map<string, Model> = new Map();
	$: {
		const lookup = buildModelIdentityLookup($models);
		modelsMap = lookup.byId;
	}

	// The reply on screen is a hermes run still executing: the composer sends
	// text as guidance into it (steer) instead of queueing a new turn. The
	// backend flags the message (`hermesRun.active === false`) the moment the
	// run ends, ahead of the post-processing that keeps it streaming, so the
	// button does not offer a steer that can only be refused.
	$: hermesRunActive = isHermesRunSteerable(
		history?.currentId ? history.messages?.[history.currentId] : null,
		$config?.hermes_agent_model_ids,
		selectedModels?.[0]
	);
	// The dialog on screen is the freshest signal; the sidebar poll (10s) covers
	// a request that arrived while this chat was not open.
	$: hermesRunAwaitingApproval =
		hermesRunActive &&
		(showHermesApproval ||
			$hermesActiveRuns.some((run) => run.chat_id === $chatId && run.awaiting_approval));
	const getModelById = (id: string): Model | undefined => modelsMap.get(id);
	const getCanonicalModelId = (id: string): string =>
		resolveModelSelectionId($models, id, { preserveAmbiguous: true });
	const openModelSelector = async (index = 0, searchValue = '') => {
		const button = document.getElementById(`model-selector-${index}-button`) as HTMLButtonElement | null;
		if (!button) return;
		button.click();
		await tick();
		const input = document.getElementById('model-search-input') as HTMLInputElement | null;
		if (!input) return;
		input.focus();
		if (searchValue) {
			input.value = searchValue;
			input.dispatchEvent(new Event('input'));
		}
	};
	const promptModelReselection = async ({
		index = 0,
		rawModelId = '',
		ambiguous = false
	}: {
		index?: number;
		rawModelId?: string;
		ambiguous?: boolean;
	}) => {
		const selectorIndex = Math.max(0, index);
		if (selectorIndex >= 0) {
			const nextSelectedModels = [...selectedModels];
			while (nextSelectedModels.length <= selectorIndex) {
				nextSelectedModels.push('');
			}
			nextSelectedModels[selectorIndex] = '';
			selectedModels = nextSelectedModels;
		}

		if (ambiguous) {
			toast.error(
				$i18n.t(
					'This chat was saved in an older version with only the model name. Multiple connections now share that model. Please reselect the correct model with its connection suffix.'
				)
			);
		} else {
			toast.error(
				$i18n.t(
					'The saved model connection is no longer available. Please reselect the correct model with its connection suffix.'
				)
			);
		}

		await openModelSelector(selectorIndex, rawModelId);
	};
	const promptModelResolution = async (
		resolution: ChatModelResolution,
		index = 0
	) => {
		await promptModelReselection({
			index,
			rawModelId: resolution.searchValue || resolution.value,
			ambiguous: resolution.status === 'ambiguous'
		});
	};
	const resolveSelectedModel = (modelId: unknown, index = 0) =>
		resolveChatModelSelection($models, {
			value: modelId,
			...(buildPersistedModelSelectionHints(selectedModels)[index] ?? {})
		});
	const findBlockingSelectedModelResolution = () => {
		for (const [index, modelId] of selectedModels.entries()) {
			const resolution = resolveSelectedModel(modelId, index);
			if (isBlockingModelResolution(resolution)) {
				return { index, resolution };
			}
		}
		return null;
	};
	const resolveMessageModel = (message: any) =>
		resolveChatModelSelection($models, {
			value: message?.model,
			model_ref: message?.model_ref,
			display_name: message?.modelName
		});
	const applyResolvedMessageModel = (message: any, resolution: ChatModelResolution) => {
		if (!message || resolution.status !== 'resolved' || !resolution.model) {
			return;
		}

		message.model = resolution.value;
		message.modelName = getModelChatDisplayName(resolution.model) || resolution.model.id || resolution.value;
		const modelRef = getModelRef(resolution.model);
		if (modelRef) {
			message.model_ref = modelRef;
		}
	};
	const resolveMessageModelForAction = (message: any, index = 0) => {
		const messageResolution = resolveMessageModel(message);
		if (messageResolution.status === 'resolved') return messageResolution;

		const fallbackModelId = selectedModels[Math.max(0, index)];
		if (!fallbackModelId) return messageResolution;

		const fallbackResolution = resolveSelectedModel(fallbackModelId, index);
		if (fallbackResolution.status === 'resolved') {
			applyResolvedMessageModel(message, fallbackResolution);
			return fallbackResolution;
		}

		return messageResolution;
	};
	const buildPersistedModelSelectionHints = (modelIds: string[] = selectedModels) =>
		modelIds.map((modelId) => {
			const model = getModelById(modelId);
			return (
				buildModelSelectionHint(model) ?? {
					selection_id: `${modelId ?? ''}`.trim(),
					model_id: `${modelId ?? ''}`.trim()
				}
			);
		});
	const recoverLoadedChatModelState = (
		chatContent: any,
		loadedHistory: any,
		loadedModels: unknown
	) => {
		const rawModels = Array.isArray(loadedModels) ? loadedModels : [loadedModels ?? ''];
		const hints = getChatModelSelectionHints(chatContent);
		const selectedResolutions = resolveChatModelSelections($models, rawModels, hints);
		const latestResolvedByIndex = new Map<number, { resolution: ChatModelResolution; timestamp: number }>();

		for (const message of Object.values(loadedHistory?.messages ?? {}) as any[]) {
			if (!message || typeof message !== 'object') continue;

			if (Array.isArray(message.models)) {
				message.models = message.models.map((modelId: unknown, index: number) => {
					const resolution = resolveChatModelSelection($models, { value: modelId });
					return resolution.status === 'resolved' ? resolution.value : modelId;
				});
			}

			if (message.role !== 'assistant') continue;

			const resolution = resolveMessageModel(message);
			if (resolution.status === 'resolved') {
				applyResolvedMessageModel(message, resolution);
				const modelIdx =
					typeof message.modelIdx === 'number'
						? message.modelIdx
						: Number.isInteger(Number(message.modelIdx))
							? Number(message.modelIdx)
							: 0;
				const timestamp = Number(message.timestamp ?? 0);
				const previous = latestResolvedByIndex.get(modelIdx);
				if (!previous || timestamp >= previous.timestamp) {
					latestResolvedByIndex.set(modelIdx, { resolution, timestamp });
				}
			}
		}

		const nextSelectedModels = selectedResolutions.map((resolution, index) => {
			if (resolution.status === 'resolved') return resolution.value;
			const inferred = latestResolvedByIndex.get(index)?.resolution;
			if (inferred?.status === 'resolved') return inferred.value;
			return resolution.value;
		});
		for (const [index, item] of latestResolvedByIndex.entries()) {
			if (index >= nextSelectedModels.length && item.resolution.status === 'resolved') {
				while (nextSelectedModels.length < index) {
					nextSelectedModels.push('');
				}
				nextSelectedModels[index] = item.resolution.value;
			}
		}

		if (nextSelectedModels.length === 0 && latestResolvedByIndex.size > 0) {
			return Array.from(latestResolvedByIndex.entries())
				.sort(([left], [right]) => left - right)
				.map(([, item]) => item.resolution.value);
		}

		return nextSelectedModels.length > 0 ? nextSelectedModels : [''];
	};
	const getVisibleSkillIds = () =>
		($skillsStore ?? []).map((skill) => String(skill?.id ?? '')).filter((id) => id);
	const filterVisibleSkillIds = (ids: string[] = []) => {
		const visible = new Set(getVisibleSkillIds());
		return ids.filter((id) => visible.has(id));
	};
	// 默认技能集：模型显式配置了 skillIds 则沿用其配置，否则默认启用全部已安装技能。
	// 用户在当前对话手动增删后会置 skillSelectionTouched=true，从而覆盖此默认值。
	const getDefaultSkillIds = (model: any = null) => {
		const configured = filterVisibleSkillIds(model?.info?.meta?.skillIds ?? []);
		return configured.length > 0 ? configured : getVisibleSkillIds();
	};
	const collectRequestSkillIds = (messages: any[] = []) => {
		// 未手动调整：默认启用全部已安装技能（或模型配置的技能集）；
		// 已手动调整：尊重用户对当前对话的实际勾选（含「全部取消」=空集）。
		const baseSkillIds = skillSelectionTouched
			? selectedSkillIds
			: getDefaultSkillIds(atSelectedModel ?? getModelById(selectedModels[0]));
		const ids = new Set<string>(baseSkillIds ?? []);
		for (const message of messages ?? []) {
			if (message?.role !== 'user') {
				continue;
			}

			const content = message?.content;
			if (typeof content === 'string') {
				for (const skillId of extractSkillIdsFromText(content)) {
					ids.add(skillId);
				}
				continue;
			}

			if (Array.isArray(content)) {
				for (const item of content) {
					if (item?.type === 'text') {
						for (const skillId of extractSkillIdsFromText(item?.text ?? '')) {
							ids.add(skillId);
						}
					}
				}
			}
		}
		return Array.from(ids);
	};

	const getResolvedSelectedModelIds = () =>
		selectedModelIds.filter((id): id is string => typeof id === 'string' && id.trim() !== '');

	const getDiscussionParticipantIds = (ids: string[] = getResolvedSelectedModelIds()) =>
		getUniqueModelIds(ids).slice(0, MULTI_MODEL_DISCUSSION_MAX_MODELS);

	const getDiscussionParticipantPayload = (ids: string[]) =>
		ids
			.map((id) => {
				const model = getModelById(id);
				if (!model) return null;

				return {
					id: getModelRequestId(model),
					name: getModelChatDisplayName(model) || model.id || id
				};
			})
			.filter(Boolean) as { id: string; name: string }[];

	const buildDiscussionRequestPayload = (participantIds: string[]) => {
		const participants = getDiscussionParticipantPayload(participantIds);
		const finalModel = participants[0];

	return {
		enabled: true,
		participants: participants.map((participant) => participant.id),
		rounds: getMultiModelDiscussionRounds(),
		final_model: finalModel?.id,
		strategy: 'debate_then_summarize'
	};
};

	const buildInitialDiscussionState = (participantIds: string[]) => {
		const participants = getDiscussionParticipantPayload(participantIds);
		return {
			enabled: true,
			status: 'running',
			participants,
			rounds: [],
			finalModel: participants[0] ?? null,
			strategy: 'debate_then_summarize',
			updatedAt: Math.floor(Date.now() / 1000)
		};
	};

	const getSingleSelectedReasoningModel = (): Model | null => {
		const ids = getResolvedSelectedModelIds();
		if (ids.length !== 1) {
			return null;
		}

		return getModelById(ids[0]) ?? null;
	};

	const getSingleSelectedDedicatedImageModel = (): Model | null => {
		const model = getSingleSelectedReasoningModel();
		if (!model) {
			return null;
		}

		return isDedicatedImageGenerationChatModel(model) ? model : null;
	};

	const canUseChatImageGeneration = () =>
		Boolean($config?.features?.enable_image_generation) &&
		($user?.role === 'admin' || $user?.permissions?.features?.image_generation);

	const isImageGenerationActiveForRequest = () =>
		imageGenerationEnabled || Boolean(getSingleSelectedDedicatedImageModel());

	const getResolvedSelectedWebSearchModels = (): Model[] => {
		const ids = getResolvedSelectedModelIds();
		if (ids.length === 0) {
			return [];
		}

		const resolved = ids
			.map((id) => getModelById(id))
			.filter((model): model is Model => Boolean(model));
		return resolved.length === ids.length ? resolved : [];
	};

	const pickModelDefaultWebSearchMode = (selectedModels: Model[]): WebSearchMode => {
		const availableModes = new Set(
			buildWebSearchModeOptions(
				(key, options) => get(i18n).t(key, options),
				$config,
				selectedModels
			)
				.filter((option) => option.disabled !== true)
				.map((option) => option.value)
		);

		return (
			(['auto', 'native', 'halo', 'off'] as WebSearchMode[]).find((mode) =>
				availableModes.has(mode)
			) ?? 'off'
		);
	};

	const getSelectionDrivenWebSearchState = (): {
		mode: WebSearchMode;
		source: WebSearchModeSource;
	} | null => {
		const requestedIds = selectedModelIds.filter(
			(id): id is string => typeof id === 'string' && id.trim() !== ''
		);
		const resolvedModels = getResolvedSelectedWebSearchModels();

		if (requestedIds.length > 0 && resolvedModels.length !== requestedIds.length) {
			return null;
		}

		return resolveModelBuiltinWebSearchState(
			resolvedModels,
			getPreferredDefaultWebSearchMode(),
			pickModelDefaultWebSearchMode,
			$config?.hermes_agent_model_ids,
			$config?.features?.web_search_engine
		);
	};

	// J-3-01: Reactive flag to avoid calling createMessagesList just for emptiness check in template
	let hasMessages = false;
	$: hasMessages = hasRenderableChatHistory(history);
	$: showDirectoryBar = !$temporaryChatEnabled && !loading && Boolean($chatId && hasMessages);
	$: {
		const messageIds = new Set(Object.keys(history?.messages ?? {}));
		const nextItems = selectionThreads.items.filter((thread) =>
			messageIds.has(thread.sourceMessageId)
		);

		if (nextItems.length !== selectionThreads.items.length) {
			updateSelectionThreads(
				{
					version: 1,
					items: nextItems
				},
				{ immediate: true }
			);
		}
	}

	let taskIds: string[] | null = null;
	let stopNotice: StopNotice = null;
	// Replies whose request has not answered with a task id yet.
	const submittingReplyIds = new Set<string>();
	const responseStops = createChatStop({
		// Creating the first turn assigns its server chat ID after the stop may
		// already have been pressed. Navigation (unlike ID assignment) changes the load token.
		scope: () => JSON.stringify([$user?.id, activeChatLoadToken]),
		activeReplies: () => currentStopReplies(),
		isFinished: (id) => getHistoryMessage(id)?.done === true,
		activeTasks: () => taskIds ?? [],
		cancel: (id) => stopTask(localStorage.token, id, AbortSignal.timeout(12000)),
		acknowledge: (id, current) => acknowledgeResponseStop(id, current),
		forgetTask: (id) => {
			if (taskIds?.includes(id)) taskIds = taskIds.filter((task) => task !== id);
		},
		submitting: () => submittingReplyIds.size > 0,
		refresh: () => liveChatSync.request(),
		notice: (value) => (stopNotice = value)
	});
	// Include terminal snapshots/events, failed submissions and navigation.
	$: {
		history; activeChatLoadToken; $user;
		responseStops.reconcile();
	}
	// Messages typed while a reply runs, sent when it finishes. Each belongs
	// to the chat it was typed in: one list for the whole page sent a message
	// queued in chat A into chat B once B's reply ended.
	type QueueRoute = { ids: string[]; labels: string[]; discussion: boolean; mentioned: boolean; features: string };
	const queueFeatureIntent = () => JSON.stringify([
		canUseChatImageGeneration() && isImageGenerationActiveForRequest(), webSearchMode,
		selectedToolIds, selectedSkillIds, codeInterpreterEnabled
	]);
	let messageQueue: {
		route?: QueueRoute;
		id: string;
		chatId: string;
		state?: 'sending' | 'blocked';
		prompt: string;
		files: any[];
		referenceFiles?: any[];
		hermesOptions?: HermesRunOptions | null;
	}[] = [];
	$: currentChatQueue = messageQueue.filter((item) => item.chatId === ($chatId || ''));

	// Send the next message queued for `forChatId`, if that chat is on screen
	// and idle (its reply may have finished while another chat was open).
	// Called when this tab's reply finishes and after every sync with the
	// server, so a reply started in another tab or before a reload also lets
	// the queue go. One message at a time: the next waits for this one's reply.
	let drainingQueue = false;
	const drainQueuedMessage = async (forChatId: string) => {
		if (drainingQueue || !forChatId || ($chatId || '') !== forChatId) return;
		const currentMessage = history?.currentId ? history.messages?.[history.currentId] : null;
		if ((taskIds?.length ?? 0) > 0 || (currentMessage && currentMessage.done === false)) return;
		const next = messageQueue.find((item) => item.chatId === forChatId);
		if (!next || next.state) return;
		const mark = (state: 'sending' | 'blocked') => {
			messageQueue = messageQueue.map((item) => item.id === next.id ? { ...item, state } : item);
		};
		mark('sending');
		drainingQueue = true;
		try {
			await submitPrompt(next.prompt, {
				referenceFiles: next.referenceFiles ?? [],
				hermesOptions: next.hermesOptions,
				queuedFiles: next.files ?? [],
				...(next.route ? {queuedRoute: next.route} : {}),
				onAdmitted: () => {
					messageQueue = messageQueue.filter((item) => item.id !== next.id);
				}
			});
		} finally {
			// Still here = no local turn was admitted. Do not retry on the next sync.
			if (messageQueue.some((item) => item.id === next.id)) mark('blocked');
			drainingQueue = false;
		}
	};
	const retryQueuedMessage = (id: string) => {
		const item = messageQueue.find((m) => m.id === id && m.chatId === ($chatId || '') && m.state === 'blocked');
		if (!item) return;
		messageQueue = messageQueue.map((m) => m.id === id ? { ...m, state: undefined } : m);
		return drainQueuedMessage(item.chatId);
	};
	// Take a queued message back into the input to edit it. Its dispatch was
	// taken off the panel when it was queued; it comes back with the text, as an
	// unsent message's does.
	const editQueuedMessage = (id: string) => {
		const item = messageQueue.find((m) => m.id === id);
		if (!item || item.state === 'sending') return;
		// Whatever is in the input already stays, after the queued text.
		const draft = `${prompt ?? ''}`;
		prompt = draft.trim() ? `${item.prompt}\n\n${draft}` : item.prompt;
		files = [...(item.files ?? []), ...(files ?? [])];
		if (item.hermesOptions?.dispatch) {
			hermesOptions = { ...hermesOptions, dispatch: hermesDispatchToRestore(item.hermesOptions) };
		}
		messageQueue = messageQueue.filter((m) => m.id !== id);
	};
	let branchingMessageId: string | null = null;

	// Temporary instruction for regeneration with modifications (e.g. "more concise")
	let _pendingInstruction: string | null = null;
	// A failed edit retried without its reference images: the image request of
	// this one regeneration has no source ("none"), the reply records it.
	let _pendingImageSourceScope: 'none' | null = null;
	// 「换模型重试」 under a failed Hermes reply: this one regeneration runs with that model
	// (model '' = hermes' default) instead of the one the message recorded.
	let _pendingHermesModel: { model: string; provider: string } | null = null;

	// Chat Input
	let prompt = '';
	let chatFiles = [];
	let files: typeof messageQueue[number]['files'] = [];
	// A replacement draft can have the same text/attachments as the submitted one.
	// Count edits (including in-place file changes) rather than equating those drafts.
	let composerTextRevision = 0;
	$: { prompt; composerTextRevision += 1; }
	let steerDraftRevision = 0;
	$: {
		prompt; files;
		steerDraftRevision += 1;
	}
	// The new chat goes into this project folder (在此分组新建对话).
	let pendingFolder: { id: string; name: string } | null = null;
	// A send is waiting for its attachments to finish uploading.
	let waitingForUploads = false;

	// A draft handed over (「带去新对话」 from 讨论台): the new chat's composer mounts after this and its
	// editor starts out empty, writing '' back; so the draft is set again once it is on screen.
	const applyHandedDraft = async (text: string) => {
		prompt = text;
		// for the first seconds, put it back whenever the mounting composer empties it (not after a send)
		const until = Date.now() + 3000;
		while (Date.now() < until) {
			await new Promise((resolve) => setTimeout(resolve, 100));
			if (history?.currentId) return;
			if (!prompt.trim()) prompt = text;
		}
	};

	// Ticking several models in the model menu means a discussion: 讨论台 opens with them as
	// seats, the draft as its question, the attachments, and — in a chat that has messages — this
	// conversation as background, with a way back here. The chat itself is left as it was.
	const handOffToDiscussion = (seatModels: string[]) => {
		handOff(
			typeof sessionStorage === 'undefined' ? null : sessionStorage,
			chatHandoff('discuss', { text: prompt, files, history, chatId: $chatId, title: $chatTitle, models: seatModels })
		);
		goto(HANDOFF_PATH.discuss);
	};
	let params = {};
	// The frame and quality a new chat's image generation starts with (the last ones sent).
	let rememberedImageConfig: ImageTemplateConfig | null = null;
	const recallChatImageMemory = () => {
		try {
			return parseChatImageMemory(localStorage.getItem(CHAT_IMAGE_MEMORY_KEY));
		} catch {
			return null;
		}
	};
	// Takes what a request actually sent: at the moment Enter is pressed the panel may
	// not have applied a new chat's remembered frame yet.
	const rememberChatImageOptions = (sentOptions: Record<string, any> | undefined) => {
		try {
			localStorage.setItem(
				CHAT_IMAGE_MEMORY_KEY,
				JSON.stringify(chatImageMemoryFromOptions(sentOptions ?? {}))
			);
		} catch {
			// Storage full or blocked: the next chat starts at the defaults.
		}
	};
	let dismissedImageGenerationReferenceKey = '';
	let latestImageGenerationReferenceFiles: any[] = [];
	let latestImageGenerationReferenceKey = '';
	let activeImageGenerationReferenceFiles: any[] = [];
	$: latestImageGenerationReferenceFiles = getLatestImageGenerationReferenceFiles(history);
	$: latestImageGenerationReferenceKey = getImageGenerationReferenceKey(
		latestImageGenerationReferenceFiles
	);
	$: activeImageGenerationReferenceFiles =
		files.length === 0 &&
		latestImageGenerationReferenceFiles.length > 0 &&
		latestImageGenerationReferenceKey !== dismissedImageGenerationReferenceKey
			? latestImageGenerationReferenceFiles
			: [];
	const dismissImageGenerationReference = () => {
		if (latestImageGenerationReferenceKey) {
			dismissedImageGenerationReferenceKey = latestImageGenerationReferenceKey;
		}
	};

	let reasoningEffort: string | null = null;
	// The composer's "Hermes 选项": the model is kept for the chat (in its
	// composer state); 派发方式 applies to the next message only.
	let hermesOptions: HermesRunOptions = { ...EMPTY_HERMES_RUN_OPTIONS };
	$: showHermesOptions = isHermesAgentModelId(
		selectedModels?.[0],
		$config?.hermes_agent_model_ids
	);
	// 方式 (精答 / 讨论 / 协作 / 自动, the composer's ModePicker) sends the result back into this
	// chat, so a temporary chat has nowhere to put it; and models answering side by side would
	// each hand the message over once.
	$: modeBlockedReason = $temporaryChatEnabled
		? '临时对话不保存，结果没处发回；关掉临时对话后可以用精答、讨论或协作'
		: (selectedModels ?? []).filter((id) => `${id ?? ''}`.trim()).length > 1
			? '并排多个模型时只能直接回答'
			: '';
	// What the panel's dispatch still means after the model or the chat changed: off Hermes a
	// runner, 自动 or "Hermes 自己" goes back to 直接 (only 精答 / 讨论 / 协作 work with every
	// model), and a 方式 that cannot be used now does too.
	$: {
		const kept = modeBlockedReason && isModeDispatch(hermesOptions.dispatch)
			? ''
			: dispatchForModel(hermesOptions.dispatch, showHermesOptions);
		if (kept !== hermesOptions.dispatch) hermesOptions = { ...hermesOptions, dispatch: kept };
	}
	// How full the context is (the ring by the send button) and 总结后在新对话继续.
	// Counted again when the message on screen changes or finishes, not on every
	// streamed chunk. Hermes keeps its own context; an image model has none to fill.
	let contextUsage: ContextUsage | null = null;
	let contextUsageKey = '';
	let handingOff = false;
	$: {
		const currentMessage = history?.currentId ? history.messages?.[history.currentId] : null;
		const modelId = selectedModels?.[0] ?? '';
		const key = `${$chatId}|${history?.currentId ?? ''}|${currentMessage?.done ?? ''}|${modelId}|${modelsMap.size}`;
		if (key !== contextUsageKey) {
			contextUsageKey = key;
			const model = modelId ? getModelById(modelId) : null;
			if (!$chatId || !currentMessage || showHermesOptions || isDedicatedImageGenerationChatModel(model)) {
				contextUsage = null;
			} else {
				const contextWindow = resolveContextWindow(model as Record<string, any> | null);
				contextUsage = computeContextUsage(history, contextWindow.tokens, contextWindow.source);
			}
		}
	}
	$: canHandoff = Boolean(
		contextUsage && $chatId && $chatId !== 'local' && !$temporaryChatEnabled && selectedModels?.[0]
	);

	const continueInNewChat = async () => {
		const sourceChatId = $chatId;
		const modelId = selectedModels?.[0];
		if (handingOff || !canHandoff || !sourceChatId || !modelId) return;
		handingOff = true;
		try {
			const created = await createChatHandoff(
				localStorage.token,
				sourceChatId,
				modelId,
				contextUsage?.window ?? null
			);
			chatListRefreshTarget.set({
				id: created.id,
				title: created.title,
				updated_at: created.updated_at,
				created_at: created.created_at,
				assistant_id: created.assistant_id ?? null,
				folder_id: created.folder_id ?? null
			});
			chatListRefreshRevision.update((value) => value + 1);
			await goto(`/c/${created.id}`);
			toast.success(
				created.omitted > 0
					? `已在新对话继续（最早的 ${created.omitted} 条消息太长没放进摘要）`
					: '已在新对话继续'
			);
		} catch (error) {
			toast.error(typeof error === 'string' && error ? error : '总结失败，请稍后再试');
		} finally {
			handingOff = false;
		}
	};

	// "接着上次": the chat ends on a runner's report, so a message left on
	// "直接" goes back to that run's session instead of to hermes' model.
	$: hermesContinuation = showHermesOptions ? findHermesContinuation(history) : null;

	$: discussionRoomId = discussionRoomForReply(history);
	$: followupHermes = discussionRoomId
		? ($models ?? []).find((model) => getModelSelectionId(model) === selectedModels[0] && isHermesAgentModel(model, $config?.hermes_agent_model_ids))
			?? ($models ?? []).find((model) => isHermesAgentModel(model, $config?.hermes_agent_model_ids))
		: null;

	const prepareDiscussionExecution = async (text: string) => {
		if (!followupHermes) return;
		if (activeAssistant) deactivateAssistant();
		selectedModels = [getModelSelectionId(followupHermes)];
		atSelectedModel = undefined;
		multiModelDiscussionEnabled = false;
		hermesOptions = { ...hermesOptions, dispatch: 'hermes' };
		if (!prompt.startsWith(text)) prompt = prompt.trim() ? `${text}\n\n${prompt}` : text;
		await tick();
		document.getElementById('chat-input')?.focus();
	};

	// What a message about to be sent carries. A dispatch covers this one message: "进度怎么样？"
	// in a chat left on reclaude started another reclaude run with that as its task. Another
	// model than Hermes takes 精答 / 讨论 / 协作 only, as the dispatch alone (null otherwise):
	// no runner, no 自动, no run to go back to.
	const takeHermesOptionsForMessage = (
		userPrompt: unknown = '',
		parentId: string | null = history?.currentId ?? null
	): HermesRunOptions | null => {
		if (!showHermesOptions) {
			const sentMode = modeBlockedReason ? null : modeOptionsForMessage(hermesOptions, userPrompt);
			if (hermesOptions.dispatch) {
				hermesOptions = hermesOptionsToKeep(hermesOptions);
			}
			return sentMode;
		}
		const sent = hermesOptionsForMessage(
			hermesOptions,
			findHermesContinuation({ currentId: parentId, messages: history?.messages }),
			userPrompt
		);
		if (hermesOptions.dispatch) {
			hermesOptions = hermesOptionsToKeep(hermesOptions);
		}
		return sent;
	};
		let maxThinkingTokens: number | null = null;
		let lastFreshChatRequest = '';

		// 网页默认思考强度的本地兜底档位（与 ThinkingControl.defaultEffortSteps 对齐）
		const DEFAULT_EFFORT_STEP_VALUES = ['none', null, 'low', 'medium', 'high', 'xhigh', 'max'];

		// 判断某 effort 档位是否被当前模型支持：
		// Anthropic 模型用 getAnthropicEffortSteps（不含 xhigh），其余用通用档位。
		const isEffortSupportedByModel = (model: any, effort: string): boolean => {
			const steps = getAnthropicEffortSteps(model) ?? null;
			const allowed = steps
				? steps.map((s) => s.value)
				: DEFAULT_EFFORT_STEP_VALUES;
			return allowed.includes(effort);
		};

		// 全新对话读取全局默认思考强度/预算（来自 /api/config），并按当前模型能力兜底。
		const applyGlobalDefaultThinking = () => {
			const haloclawDefaults = $config?.features?.haloclaw ?? {};
			const defaultEffort: string | null = haloclawDefaults.default_reasoning_effort ?? 'xhigh';
			const defaultBudgetRaw = haloclawDefaults.default_max_thinking_tokens;
			const defaultBudget =
				defaultBudgetRaw === null || defaultBudgetRaw === undefined
					? null
					: Number(defaultBudgetRaw);

			// 预算模式优先（与后端 resolve_default_thinking 一致：budget 非空则忽略 effort）
			if (defaultBudget != null && Number.isFinite(defaultBudget) && defaultBudget > 0) {
				maxThinkingTokens = defaultBudget;
				reasoningEffort = null;
				return;
			}

			maxThinkingTokens = null;
			if (!defaultEffort || defaultEffort === 'none') {
				reasoningEffort = null;
				return;
			}

			const currentModel = getModelById(selectedModels?.[0] ?? '');
			reasoningEffort = isEffortSupportedByModel(currentModel, defaultEffort)
				? defaultEffort
				: null;
		};
		let lastHandledNewChatRequestId = '';
		// Flag to prevent sessionStorage recovery from overriding a deliberate fresh chat reset
		let freshChatActive = false;
		let webSearchSelectionSyncReady = false;

	// Bidirectional sync: Controls sidebar params ↔ inline ThinkingControl
	// 用缓存值打断 reactive 级联：正向同步更新缓存 → 反向 onChange 检测到缓存一致则跳过
	let _lastSyncedEffort: string | null = null;
	let _lastSyncedTokens: number | null = null;
	let reasoningSelectionTrackingReady = false;
	let lastReasoningSelectionKey = '';

	const syncReasoningUiState = (effort: unknown, tokens: unknown) => {
		const normalizedEffort = normalizeReasoningEffortValue(effort);
		const normalizedTokens = normalizeThinkingTokenValue(tokens);

		_lastSyncedEffort = normalizedEffort;
		_lastSyncedTokens = normalizedTokens;

		if (reasoningEffort !== normalizedEffort) {
			reasoningEffort = normalizedEffort;
		}

		if (maxThinkingTokens !== normalizedTokens) {
			maxThinkingTokens = normalizedTokens;
		}
	};

	const syncReasoningParamsState = (effort: unknown, tokens: unknown) => {
		const normalizedEffort = normalizeReasoningEffortValue(effort);
		const normalizedTokens = normalizeThinkingTokenValue(tokens);
		const currentEffort = normalizeReasoningEffortValue(params?.reasoning_effort ?? null);
		const currentTokens = normalizeThinkingTokenValue(params?.max_thinking_tokens ?? null);

		if (currentEffort === normalizedEffort && currentTokens === normalizedTokens) {
			return;
		}

		params = {
			...params,
			reasoning_effort: normalizedEffort,
			max_thinking_tokens: normalizedTokens
		};
	};

	const setSharedReasoningState = ({
		effort,
		tokens,
		syncParams = true
	}: {
		effort: unknown;
		tokens: unknown;
		syncParams?: boolean;
	}) => {
		syncReasoningUiState(effort, tokens);

		if (syncParams) {
			syncReasoningParamsState(effort, tokens);
		}
	};

	const applyReasoningSelectionDefaults = () => {
		const ids = getResolvedSelectedModelIds();
		const singleModel = getSingleSelectedReasoningModel();

		if (ids.length !== 1 || !singleModel) {
			setSharedReasoningState({ effort: null, tokens: null });
			return;
		}

		setSharedReasoningState({
			effort: getModelDefaultReasoningEffort(singleModel),
			tokens: null
		});
	};

	const resetReasoningSelectionTracking = () => {
		reasoningSelectionTrackingReady = false;
		lastReasoningSelectionKey = '';
	};

	const initializeReasoningSelectionTracking = () => {
		lastReasoningSelectionKey = getResolvedSelectedModelIds().join('|');
		reasoningSelectionTrackingReady = true;
	};

	const activateAssistant = (value: Record<string, unknown> | ChatAssistantSnapshot | null) => {
		const assistant = toChatAssistantSnapshot(value as Record<string, unknown> | null);
		if (!assistant) {
			return;
		}

		activeAssistant = assistant;
		params = {
			...params,
			system: assistant.prompt
		};
		persistChatComposerState();
	};

	const deactivateAssistant = () => {
		const assistantPrompt = activeAssistant?.prompt ?? null;
		activeAssistant = null;

		if (assistantPrompt && params?.system === assistantPrompt) {
			const { system: _system, ...rest } = params;
			params = rest;
		}

		persistChatComposerState();
	};

	const getRequestStopTokens = () => {
		const rawStop = params?.stop ?? $settings?.params?.stop;
		if (!rawStop) {
			return undefined;
		}

		return String(rawStop)
			.split(',')
			.map((token) => token.trim())
			.filter(Boolean)
			.map((str) => decodeURIComponent(JSON.parse('"' + str.replace(/\"/g, '\\"') + '"')));
	};

	const getEffectiveChatSystemPrompt = () => {
		const chatSystem =
			typeof params?.system === 'string' && params.system.trim() ? params.system : null;
		const globalSystem =
			typeof $settings?.system === 'string' && $settings.system.trim() ? $settings.system : null;

		return chatSystem ?? globalSystem;
	};

	const buildFloatingRequestMessages = async (messages) => {
		const effectiveSystemPrompt = getEffectiveChatSystemPrompt();
		const systemPrompt = effectiveSystemPrompt
			? promptTemplate(
					effectiveSystemPrompt,
					$user?.name,
					$settings?.userLocation
						? await getAndUpdateUserLocation(localStorage.token).catch((err) => {
								console.error(err);
								return undefined;
							})
						: undefined
				)
			: null;

		return [
			systemPrompt
				? {
						role: 'system',
						content: systemPrompt
					}
				: undefined,
			...messages.map((message) => {
				const textContent = stripSkillTagsFromText(
					message?.merged?.content ?? processDetails(message?.content ?? '')
				);
				const imageFiles = (message?.files ?? []).filter((file) => file.type === 'image');

				return {
					role: message.role,
					...(imageFiles.length > 0 && message.role === 'user'
						? {
								content: [
									{
										type: 'text',
										text: textContent
									},
									...imageFiles.map((file) => ({
										type: 'image_url',
										image_url: {
											url: buildModelImageRequestUrl(file)
										}
									}))
								]
							}
						: {
								content: textContent
							})
				};
			})
		].filter(
			(message) =>
				message &&
				(message.role === 'user' ||
					(typeof message.content === 'string' && message.content.trim()) ||
					Array.isArray(message.content))
		);
	};

	const shouldIncludeUsageStreamOption = (model) => {
		const usageCapability = model?.info?.meta?.capabilities?.usage;
		if (typeof usageCapability === 'boolean') {
			return usageCapability;
		}

		// Base OpenAI-compatible models often have no workspace capability metadata,
		// but many compatible upstreams still support `stream_options.include_usage`.
		return model?.owned_by === 'openai';
	};

	const buildFloatingChatRequest = async ({
		modelId,
		messages,
		stream = true
	}: {
		modelId: string;
		messages: any[];
		stream?: boolean;
	}) => {
		const model = getModelById(modelId);
		if (!model) {
			throw new Error(`Model ${modelId} not found`);
		}

		const requestMessages = await buildFloatingRequestMessages(messages);
		const requestSkillIds = collectRequestSkillIds(messages);
		const requestedWebSearchMode = getRequestWebSearchMode(model);
		const requestFiles = structuredClone(chatFiles);
		const imageGenerationActive = canUseChatImageGeneration()
			? isImageGenerationActiveForRequest()
			: false;
		const requestReasoningEffort = maxThinkingTokens === 0 ? 'none' : reasoningEffort;

		return {
			stream,
			model: getModelRequestId(model),
			messages: requestMessages,
			params: {
				...$settings?.params,
				...params,
				...(requestReasoningEffort ? { reasoning_effort: requestReasoningEffort } : {}),
				...(maxThinkingTokens != null && maxThinkingTokens > 0
					? { thinking: { type: 'enabled', budget_tokens: maxThinkingTokens } }
					: {}),
				format: $settings.requestFormat ?? undefined,
				keep_alive: $settings.keepAlive ?? undefined,
				stop: getRequestStopTokens()
			},
			files: Array.isArray(requestFiles) ? requestFiles : [],
			tool_ids: selectedToolIds.length > 0 ? selectedToolIds : undefined,
			skill_ids: requestSkillIds.length > 0 ? requestSkillIds : undefined,
			skill_selection_touched: skillSelectionTouched ? true : undefined,
			tool_servers: $toolServers,
			features: {
				memory: $settings?.memory ?? false,
				html_visual_artifacts: serializeHtmlVisualMode($settings?.htmlVisualArtifacts),
				html_visual_surface: 'halowebui-web',
				image_generation: imageGenerationActive,
				image_generation_options: imageGenerationActive
					? getImageGenerationOptionsPayload()
					: undefined,
				code_interpreter:
					$config?.features?.enable_code_interpreter &&
					($user?.role === 'admin' || $user?.permissions?.features?.code_interpreter)
						? codeInterpreterEnabled
						: false,
				web_search: requestedWebSearchMode !== 'off',
				web_search_mode: requestedWebSearchMode !== 'off' ? requestedWebSearchMode : undefined
			},
			variables: {
				...getPromptVariables(
					$user?.name,
					$settings?.userLocation
						? await getAndUpdateUserLocation(localStorage.token).catch((err) => {
								console.error(err);
								return undefined;
							})
						: undefined
				)
			},
			session_id: $socket?.id ?? undefined,
			chat_id: $chatId ?? undefined,
			model_item: model,
			...(stream && shouldIncludeUsageStreamOption(model)
				? {
						stream_options: {
							include_usage: true
						}
					}
				: {})
		};
	};

	setContext('floatingChatRequestFactory', buildFloatingChatRequest);

	const isChatWebSearchFeatureEnabled = () =>
		Boolean($config?.features?.enable_halo_web_search ?? $config?.features?.enable_web_search) ||
		Boolean($config?.features?.enable_native_web_search);

	const canUseChatWebSearch = () =>
		isChatWebSearchFeatureEnabled() &&
		($user?.role === 'admin' || $user?.permissions?.features?.web_search);

	// A model that turns web search off never gets it, even while the composer still shows
	// the mode a previous selection left behind.
	const getRequestWebSearchMode = (model: Model): WebSearchMode =>
		canUseChatWebSearch() &&
		getModelWebSearchPreference(
			model,
			$config?.hermes_agent_model_ids,
			$config?.features?.web_search_engine
		) !== false
			? normalizeWebSearchMode(webSearchMode, 'off')
			: 'off';

	const getPreferredDefaultWebSearchMode = (
		selectedModelsForMode: Model[] = getResolvedSelectedWebSearchModels()
	): WebSearchMode =>
		resolveConfiguredDefaultWebSearchMode(
			(key, options) => get(i18n).t(key, options),
			$config,
			selectedModelsForMode,
			canUseChatWebSearch()
		);

	// Picking a dedicated image model switches image generation on; switching
	// from it to any other selection switches it off again, so the image chip,
	// its settings and the image prompt templates leave with the model (the
	// options stay for when an image model is picked again). Opening a chat or a
	// new chat is not a switch: the image toggle it restores is left alone.
	let lastAutoImageGenerationSelectionKey = '';
	const syncImageGenerationForDedicatedModel = ({ force = false } = {}) => {
		const dedicatedImageModel = getSingleSelectedDedicatedImageModel();
		const dedicatedImageSelectionKey = dedicatedImageModel ? getModelRequestId(dedicatedImageModel) : '';

		if (!dedicatedImageSelectionKey) {
			const leftDedicatedImageModel = lastAutoImageGenerationSelectionKey !== '';
			lastAutoImageGenerationSelectionKey = '';
			if (leftDedicatedImageModel && composerStateSyncReady && imageGenerationEnabled) {
				imageGenerationEnabled = false;
				persistChatComposerState();
				return true;
			}
			return false;
		}

		if (
			!canUseChatImageGeneration() ||
			(!force && lastAutoImageGenerationSelectionKey === dedicatedImageSelectionKey)
		) {
			return false;
		}

		lastAutoImageGenerationSelectionKey = dedicatedImageSelectionKey;
		if (!imageGenerationEnabled) {
			imageGenerationEnabled = true;
			return true;
		}

		return false;
	};

	$: {
		selectedModelIds;
		modelsMap;
		$config?.features?.enable_image_generation;
		$user?.role;
		$user?.permissions?.features?.image_generation;

		syncImageGenerationForDedicatedModel();
	}

	const decodeTokenUserId = (token: string | null | undefined): string | null => {
		if (!token || typeof atob !== 'function') {
			return null;
		}

		try {
			const [, payload = ''] = token.split('.');
			if (!payload) {
				return null;
			}

			const normalized = payload.replace(/-/g, '+').replace(/_/g, '/');
			const padded = normalized.padEnd(
				normalized.length + ((4 - (normalized.length % 4)) % 4),
				'='
			);
			const decoded = JSON.parse(atob(padded));
			const value = typeof decoded?.id === 'string' ? decoded.id.trim() : '';
			return value || null;
		} catch {
			return null;
		}
	};

	const getChatStorageUserScope = (): string => {
		const directUserId = typeof $user?.id === 'string' ? $user.id.trim() : '';
		if (directUserId) {
			return directUserId;
		}

		if (typeof localStorage !== 'undefined') {
			const tokenUserId = decodeTokenUserId(localStorage.token);
			if (tokenUserId) {
				return tokenUserId;
			}
		}

		return 'anonymous';
	};

	const buildScopedStorageKey = (baseKey: string) => `${baseKey}::${getChatStorageUserScope()}`;

	const readStorageItem = (
		storage: Storage,
		scopedKey: string,
		legacyKey?: string | null
	): { value: string | null; usedLegacy: boolean } => {
		const scopedValue = readStored(scopedKey, storage);
		if (scopedValue !== null) {
			return { value: scopedValue, usedLegacy: false };
		}

		if (!legacyKey || legacyKey === scopedKey) {
			return { value: null, usedLegacy: false };
		}

		const legacyValue = readStored(legacyKey, storage);
		return { value: legacyValue, usedLegacy: legacyValue !== null };
	};

	const migrateStorageItem = (
		storage: Storage,
		scopedKey: string,
		legacyKey: string | null | undefined,
		value: string | null
	) => {
		if (value === null) {
			return;
		}

		writeStored(scopedKey, value, storage);
		if (legacyKey && legacyKey !== scopedKey) {
			removeStored(legacyKey, storage);
		}
	};

	const getImageGenerationOptionsPayload = (requestOptions: Record<string, string> = {}) => {
		const payload = {
			...sanitizeChatImageGenerationOptions(imageGenerationOptions),
			...requestOptions
		};
		const dedicatedImageModel = getSingleSelectedDedicatedImageModel();
		if (dedicatedImageModel?.id) {
			payload.model = getModelRequestId(dedicatedImageModel);
			const modelRef = getModelRef(dedicatedImageModel);
			if (modelRef) {
				payload.model_ref = modelRef;
			}
		}
		return Object.keys(payload).length > 0 ? payload : undefined;
	};

	const chatImageGenerationOptionKeys = [
		'model',
		'model_ref',
		'size',
		'image_size',
		'aspect_ratio',
		'resolution',
		'n',
		'negative_prompt',
		'credential_source',
		'connection_index',
		'steps',
		'background',
		'quality',
		'output_format',
		'image_route_mode'
	] as const;

	const sanitizeChatImageGenerationOptions = (options: unknown): ImageGenerationOptions => {
		if (!options || typeof options !== 'object' || Array.isArray(options)) {
			return {};
		}

		const raw = options as Record<string, unknown>;
		const payload: Record<string, unknown> = {};
		for (const key of chatImageGenerationOptionKeys) {
			const value = raw[key];
			if (value === undefined || value === null || value === '') {
				continue;
			}
			if (key === 'model_ref' && (typeof value !== 'object' || Array.isArray(value))) {
				continue;
			}
			payload[key] = value;
		}

		return payload as ImageGenerationOptions;
	};

	const supportsToolValvesContext = (id: string | null | undefined): id is string =>
		Boolean(id) && !String(id).startsWith('mcp:') && !String(id).startsWith('server:');

	$: currentValvesContext = (() => {
		const activeModelId =
			atSelectedModel?.id ??
			(selectedModelIds.length === 1 && selectedModelIds[0] ? selectedModelIds[0] : null);
		if (activeModelId) {
			const model = getModelById(activeModelId);
			if (model?.pipe) {
				return {
					tab: 'functions' as const,
					id: getFunctionPipeRootId(model.id || activeModelId)
				};
			}
		}

		const preferredToolId = selectedToolIds.find((id) => supportsToolValvesContext(id));
		if (preferredToolId) {
			return {
				tab: 'tools' as const,
				id: preferredToolId
			};
		}

		return null;
	})();

	const resolveStoredWebSearchState = (
		value:
			| {
					webSearchMode?: unknown;
					webSearchEnabled?: unknown;
					webSearchModeSource?: unknown;
					webSearchModeTouched?: unknown;
			  }
			| null
			| undefined,
		fallback: WebSearchMode = getPreferredDefaultWebSearchMode()
	): { mode: WebSearchMode; source: WebSearchModeSource } => {
		const hasLegacyState =
			value?.webSearchMode !== undefined || value?.webSearchEnabled === true;

		if (value?.webSearchMode !== undefined) {
			return {
				mode: normalizeWebSearchMode(value.webSearchMode, fallback),
				source:
					value?.webSearchModeSource !== undefined
						? normalizeWebSearchModeSource(value.webSearchModeSource, 'default')
						: value?.webSearchModeTouched === true || hasLegacyState
							? 'user'
							: 'default'
			};
		}

		if (value?.webSearchEnabled === true) {
			return {
				mode: 'halo',
				source:
					value?.webSearchModeSource !== undefined
						? normalizeWebSearchModeSource(value.webSearchModeSource, 'default')
						: value?.webSearchModeTouched === true || hasLegacyState
							? 'user'
							: 'default'
			};
		}

		return {
			mode: fallback,
			source:
				value?.webSearchModeSource !== undefined
					? normalizeWebSearchModeSource(value.webSearchModeSource, 'default')
					: value?.webSearchModeTouched === true
						? 'user'
						: 'default'
		};
	};

	const getLegacyChatSessionStateKey = (id: string | null | undefined = $chatId || chatIdProp) =>
		`chat-session-state-${id && id !== '' ? id : 'new'}`;

	const getChatSessionStateKey = (id: string | null | undefined = $chatId || chatIdProp) =>
		buildScopedStorageKey(getLegacyChatSessionStateKey(id));

	const getLegacyChatInputStateKey = (id: string | null | undefined = $chatId || chatIdProp) =>
		`chat-input-${id ?? ''}`;

	const getChatInputStateKey = (id: string | null | undefined = $chatId || chatIdProp) =>
		buildScopedStorageKey(getLegacyChatInputStateKey(id));

	const getLegacySelectedModelsStorageKey = () => 'selectedModels';

	const getSelectedModelsStorageKey = () =>
		buildScopedStorageKey(getLegacySelectedModelsStorageKey());

	const removeSessionSelectedModels = () => {
		if (typeof window === 'undefined') {
			return;
		}
		const scopedKey = getSelectedModelsStorageKey();
		const legacyKey = getLegacySelectedModelsStorageKey();
		sessionStorage.removeItem(scopedKey);
		if (legacyKey !== scopedKey) {
			sessionStorage.removeItem(legacyKey);
		}
	};

	const getNewChatStateInheritanceEnabled = (settingsSource = $settings) =>
		settingsSource?.newChatInheritsPreviousState ?? false;

	const shouldRestoreChatSessionState = (id: string | null | undefined) =>
		Boolean(id) || getNewChatStateInheritanceEnabled();

	const safeParseStoredJson = <T,>(rawValue: string | null | undefined, fallback: T): T => {
		if (!rawValue) {
			return fallback;
		}

		try {
			return JSON.parse(rawValue) as T;
		} catch {
			return fallback;
		}
	};

	const buildComposerStatePayload = () => ({
		selected_tool_ids: selectedToolIds,
		tool_selection_touched: toolSelectionTouched,
		selected_skill_ids: selectedSkillIds,
		skill_selection_touched: skillSelectionTouched,
		multi_model_discussion_enabled: multiModelDiscussionEnabled,
		web_search_mode: webSearchMode,
		web_search_mode_source: webSearchModeSource,
		image_generation_enabled: imageGenerationEnabled,
		image_generation_options: sanitizeChatImageGenerationOptions(imageGenerationOptions),
		code_interpreter_enabled: codeInterpreterEnabled,
		reasoning_effort: reasoningEffort,
		max_thinking_tokens: maxThinkingTokens,
		hermes_options: hermesRunOptionsForRequest(hermesOptionsToKeep(hermesOptions))
	});

	const buildLocalChatSessionState = () => ({
		...buildComposerStatePayload(),
		webSearchMode: webSearchMode,
		webSearchModeSource: webSearchModeSource,
		webSearchModeTouched: webSearchModeSource === 'user',
		selectedToolIds,
		toolSelectionTouched,
		selectedSkillIds,
		skillSelectionTouched,
		multiModelDiscussionEnabled,
		activeAssistant,
		systemPrompt: typeof params?.system === 'string' ? params.system : null,
		imageGenerationEnabled,
		imageGenerationOptions: sanitizeChatImageGenerationOptions(imageGenerationOptions),
		codeInterpreterEnabled,
		reasoningEffort,
		maxThinkingTokens
	});

	const applyComposerState = (
		state: Record<string, any> | null | undefined,
		options: { markPersisted?: boolean } = {}
	) => {
		if (!state || typeof state !== 'object') {
			return false;
		}

		const hasComposerKeys = [
			'selected_tool_ids',
			'selectedToolIds',
			'selected_skill_ids',
			'selectedSkillIds',
			'web_search_mode',
			'webSearchMode',
			'multi_model_discussion_enabled',
			'multiModelDiscussionEnabled',
			'image_generation_enabled',
			'imageGenerationEnabled',
			'code_interpreter_enabled',
			'codeInterpreterEnabled',
			'reasoning_effort',
			'reasoningEffort',
			'max_thinking_tokens',
			'maxThinkingTokens',
			'hermes_options'
		].some((key) => key in state);
		if (!hasComposerKeys) {
			return false;
		}

		const restoredToolIds = state.selected_tool_ids ?? state.selectedToolIds;
		if (Array.isArray(restoredToolIds)) {
			selectedToolIds = restoredToolIds.map((id) => String(id ?? '').trim()).filter(Boolean);
		}
		if (
			state.tool_selection_touched !== undefined ||
			state.toolSelectionTouched !== undefined
		) {
			toolSelectionTouched = Boolean(
				state.tool_selection_touched ?? state.toolSelectionTouched
			);
		}

		const restoredSkillIds = state.selected_skill_ids ?? state.selectedSkillIds;
		if (Array.isArray(restoredSkillIds)) {
			selectedSkillIds = restoredSkillIds.map((id) => String(id ?? '').trim()).filter(Boolean);
		}
		if (
			state.skill_selection_touched !== undefined ||
			state.skillSelectionTouched !== undefined
		) {
			skillSelectionTouched = Boolean(
				state.skill_selection_touched ?? state.skillSelectionTouched
			);
		}

		const restoredWebSearchState = resolveStoredWebSearchState({
			webSearchMode: state.web_search_mode ?? state.webSearchMode,
			webSearchModeSource: state.web_search_mode_source ?? state.webSearchModeSource,
			webSearchModeTouched:
				state.web_search_mode_source !== undefined ||
				state.webSearchModeSource !== undefined
					? normalizeWebSearchModeSource(
							state.web_search_mode_source ?? state.webSearchModeSource,
							'default'
						) === 'user'
					: state.webSearchModeTouched
		});
		webSearchMode = restoredWebSearchState.mode;
		webSearchModeSource = restoredWebSearchState.source;

		if (
			state.multi_model_discussion_enabled !== undefined ||
			state.multiModelDiscussionEnabled !== undefined
		) {
			multiModelDiscussionEnabled = Boolean(
				state.multi_model_discussion_enabled ?? state.multiModelDiscussionEnabled
			);
		}

		if (
			state.image_generation_enabled !== undefined ||
			state.imageGenerationEnabled !== undefined
		) {
			imageGenerationEnabled = Boolean(
				state.image_generation_enabled ?? state.imageGenerationEnabled
			);
		}
		if (
			state.image_generation_options !== undefined ||
			state.imageGenerationOptions !== undefined
		) {
			imageGenerationOptions = sanitizeChatImageGenerationOptions(
				state.image_generation_options ?? state.imageGenerationOptions ?? {}
			);
		}
		if (
			state.code_interpreter_enabled !== undefined ||
			state.codeInterpreterEnabled !== undefined
		) {
			codeInterpreterEnabled = Boolean(
				state.code_interpreter_enabled ?? state.codeInterpreterEnabled
			);
		}
		if (state.reasoning_effort !== undefined || state.reasoningEffort !== undefined) {
			reasoningEffort =
				normalizeReasoningEffortValue(
					state.reasoning_effort ?? state.reasoningEffort ?? null
				) ?? null;
		}
		if (
			state.max_thinking_tokens !== undefined ||
			state.maxThinkingTokens !== undefined
		) {
			maxThinkingTokens = normalizeThinkingTokenValue(
				state.max_thinking_tokens ?? state.maxThinkingTokens ?? null
			);
		}
		// Every chat starts from hermes' defaults unless it saved its own model.
		// A dispatch saved by an older version is not restored: it is per message.
		hermesOptions = hermesOptionsToKeep(state.hermes_options ?? null);

		hasPersistedComposerState = options.markPersisted === true;
		return true;
	};

	// Drafts and composer state per chat (lib/utils/storage.ts): writes never throw (they run
	// inside `$:` statements), skip what is already stored, and the draft waits for a pause in
	// typing; it is flushed before it is read and whenever the page is hidden or Chat goes.
	const chatInputStore = createDebouncedStore({ delayMs: 400 });
	const chatSessionStore = createDebouncedStore({ delayMs: 0 });
	const flushStoredComposer = (options?: { keepalive?: boolean }) => {
		chatInputStore.flush();
		chatSessionStore.flush();
		void cloudDraft?.flush?.(options?.keepalive ? { keepalive: true } : undefined);
	};
	const flushStoredComposerOnPageHide = () => flushStoredComposer({ keepalive: true });
	const flushStoredComposerWhenHidden = () => {
		if (document.visibilityState === 'hidden') flushStoredComposer({ keepalive: true });
		// Back from Telegram / QQ: bring in what was said there (chat:reload shows it).
		else if (document.visibilityState === 'visible')
			refreshHermesSessionOnReturn(localStorage.token, $chatId, chat);
	};

	const readChatInputState = (id: string | null | undefined = $chatId || chatIdProp) => {
		chatInputStore.flush();
		const scopedKey = getChatInputStateKey(id);
		const legacyKey = getLegacyChatInputStateKey(id);
		const { value, usedLegacy } = readStorageItem(localStorage, scopedKey, legacyKey);
		const parsed = safeParseStoredJson<Record<string, any> | null>(value, null);

		if (parsed && usedLegacy) {
			migrateStorageItem(localStorage, scopedKey, legacyKey, value);
		}

		return parsed;
	};

	const writeChatInputState = (
		input: Record<string, any>,
		id: string | null | undefined = $chatId || chatIdProp
	) => {
		const scopedKey = getChatInputStateKey(id);
		const legacyKey = getLegacyChatInputStateKey(id);
		const serialized = JSON.stringify(input);
		chatInputStore.set(scopedKey, serialized);
		if (legacyKey !== scopedKey) {
			chatInputStore.remove(legacyKey);
		}
	};

	const removeChatInputState = (id: string | null | undefined = $chatId || chatIdProp) => {
		const scopedKey = getChatInputStateKey(id);
		const legacyKey = getLegacyChatInputStateKey(id);
		chatInputStore.remove(scopedKey);
		if (legacyKey !== scopedKey) {
			chatInputStore.remove(legacyKey);
		}
	};

	const restoreChatInputDraft = (input: Record<string, any> | null | undefined) => {
		if (!input || typeof input !== 'object') {
			return false;
		}

		const hasPrompt = Object.prototype.hasOwnProperty.call(input, 'prompt');
		const hasFiles = Object.prototype.hasOwnProperty.call(input, 'files');
		if (!hasPrompt && !hasFiles) {
			return false;
		}

		prompt = typeof input.prompt === 'string' ? input.prompt : '';
		files = Array.isArray(input.files) ? input.files : [];
		return true;
	};

	const restoreChatSessionState = (id: string | null | undefined = $chatId || chatIdProp) => {
		try {
			if (!shouldRestoreChatSessionState(id)) {
				return false;
			}

			const scopedKey = getChatSessionStateKey(id);
			const legacyKey = getLegacyChatSessionStateKey(id);
			const { value, usedLegacy } = readStorageItem(localStorage, scopedKey, legacyKey);
			const stored = safeParseStoredJson<Record<string, any> | null>(value, null);
			if (stored && usedLegacy) {
				migrateStorageItem(localStorage, scopedKey, legacyKey, value);
			}

			const state = stored ?? readChatInputState(id);
			if (!state) {
				return false;
			}

			applyComposerState(state, { markPersisted: false });
			activeAssistant = toChatAssistantSnapshot(state.activeAssistant ?? null);

			if (typeof state.systemPrompt === 'string') {
				params = {
					...params,
					system: state.systemPrompt
				};
			} else if (activeAssistant?.prompt) {
				params = {
					...params,
					system: activeAssistant.prompt
				};
			}

			return true;
		} catch {
			return false;
		}
	};

	// Saves use `$chatId` alone: after "new chat" on /c/X the route param (chatIdProp)
	// still names X while the composer already holds the new chat's state.
	const persistChatSessionState = (id: string | null | undefined = $chatId) => {
		const scopedKey = getChatSessionStateKey(id);
		const legacyKey = getLegacyChatSessionStateKey(id);
		chatSessionStore.set(scopedKey, JSON.stringify(buildLocalChatSessionState()));
		chatSessionStore.flush();
		if (legacyKey !== scopedKey) {
			chatSessionStore.remove(legacyKey);
		}
	};

	// While a chat is loading (or a new chat is being set up) the composer holds
	// reset or half-applied state and `$chatId` can still name the chat being
	// left, so nothing is saved until the load marks the composer ready.
	const persistChatComposerState = (id: string | null | undefined = $chatId) => {
		if (!composerStateSyncReady) {
			return;
		}
		persistChatSessionState(id);
		if (!id || $temporaryChatEnabled || chat?.id !== id) {
			return;
		}

		composerStatePersister.schedule(id, buildComposerStatePayload());
	};

	const sameIds = (a: unknown, b: unknown) =>
		Array.isArray(a) &&
		Array.isArray(b) &&
		a.length === b.length &&
		a.every((value, index) => value === b[index]);

	const handleMessageInputChange = (input) => {
		const newRE = normalizeReasoningEffortValue(input.reasoningEffort ?? null);
		const newMT = normalizeThinkingTokenValue(input.maxThinkingTokens ?? null);
		const oldRE = normalizeReasoningEffortValue(params?.reasoning_effort ?? null);
		const oldMT = normalizeThinkingTokenValue(params?.max_thinking_tokens ?? null);
		if (newRE !== oldRE || newMT !== oldMT) {
			const finalMT = newRE ? null : newMT;
			_lastSyncedEffort = newRE;
			_lastSyncedTokens = finalMT;
			params = {
				...params,
				reasoning_effort: newRE,
				max_thinking_tokens: finalMT
			};
		}

		const nextWebSearchState = resolveStoredWebSearchState(
			{
				webSearchMode: input.webSearchMode,
				webSearchModeSource: input.webSearchModeSource,
				webSearchModeTouched: input.webSearchModeTouched
			},
			getPreferredDefaultWebSearchMode()
		);
		webSearchMode = nextWebSearchState.mode;
		webSearchModeSource = nextWebSearchState.source;
		// A new array on every keystroke re-ran the composer persistence below (one more
		// storage write per key): keep the old one when the ids are the same.
		const nextToolIds = Array.isArray(input.selectedToolIds)
			? input.selectedToolIds.map((id) => String(id ?? '').trim()).filter(Boolean)
			: selectedToolIds;
		if (!sameIds(nextToolIds, selectedToolIds)) selectedToolIds = nextToolIds;
		toolSelectionTouched = Boolean(input.toolSelectionTouched ?? toolSelectionTouched);
		const nextSkillIds = Array.isArray(input.selectedSkillIds)
			? input.selectedSkillIds.map((id) => String(id ?? '').trim()).filter(Boolean)
			: selectedSkillIds;
		if (!sameIds(nextSkillIds, selectedSkillIds)) selectedSkillIds = nextSkillIds;
		skillSelectionTouched = Boolean(input.skillSelectionTouched ?? skillSelectionTouched);
		reasoningEffort = newRE;
		maxThinkingTokens = newMT;

		const persistedInput = {
			...input,
			webSearchMode: nextWebSearchState.mode,
			webSearchModeSource: nextWebSearchState.source,
			webSearchModeTouched: nextWebSearchState.source === 'user'
		};

		if (input.prompt) {
			writeChatInputState(persistedInput, $chatId);
		} else {
			removeChatInputState($chatId);
		}
	};

	const removeChatSessionState = (id: string | null | undefined = $chatId || chatIdProp) => {
		const scopedKey = getChatSessionStateKey(id);
		const legacyKey = getLegacyChatSessionStateKey(id);
		chatSessionStore.remove(scopedKey);
		if (legacyKey !== scopedKey) {
			chatSessionStore.remove(legacyKey);
		}
	};

	const clearNewChatStateCache = () => {
		if (typeof window === 'undefined') {
			return;
		}
		removeChatSessionState('');
		removeChatInputState('');
		removeSessionSelectedModels();
	};

	$: if (($settings?.newChatInheritsPreviousState ?? false) === false) {
		clearNewChatStateCache();
	}

	const migrateChatSessionState = (
		fromId: string | null | undefined,
		toId: string | null | undefined
	) => {
		const fromKey = getChatSessionStateKey(fromId);
		const toKey = getChatSessionStateKey(toId);
		if (fromKey === toKey) {
			return;
		}

		chatSessionStore.flush();
		const state = readStored(fromKey);
		if (!state) {
			return;
		}

		writeStored(toKey, state);
		removeStored(fromKey);
		chatSessionStore.forget(fromKey);
		chatSessionStore.forget(toKey);
	};

	const setSelectionThreadsState = (nextState: PersistedSelectionThreads) => {
		selectionThreads = normalizeSelectionThreads(nextState);
		selectionThreadsStore.set(selectionThreads);
	};

	const normalizeSelectionThreadsForRuntime = (nextState: PersistedSelectionThreads) =>
		normalizeSelectionThreads(nextState, {
			coerceStreamingToInterrupted: true
		});

	const setRuntimeSelectionThreadsState = (nextState: PersistedSelectionThreads) => {
		selectionThreads = normalizeSelectionThreadsForRuntime(nextState);
		selectionThreadsStore.set(selectionThreads);
	};

	const persistSelectionThreads = async () => {
		if (selectionThreadsPersistTimeout) {
			clearTimeout(selectionThreadsPersistTimeout);
			selectionThreadsPersistTimeout = null;
		}

		if (!$chatId || $temporaryChatEnabled) {
			return;
		}

		await saveChatHandler($chatId, history, {
			selectionThreads
		});
	};

	const scheduleSelectionThreadsPersist = (delay = 250) => {
		if (selectionThreadsPersistTimeout) {
			clearTimeout(selectionThreadsPersistTimeout);
			selectionThreadsPersistTimeout = null;
		}

		if ($temporaryChatEnabled || !$chatId) {
			return;
		}

		selectionThreadsPersistTimeout = setTimeout(() => {
			void persistSelectionThreads();
		}, delay);
	};

	const updateSelectionThreads = (
		nextStateOrUpdater:
			| PersistedSelectionThreads
			| ((current: PersistedSelectionThreads) => PersistedSelectionThreads),
		options: {
			persist?: boolean;
			immediate?: boolean;
		} = {}
	) => {
		const { persist = true, immediate = false } = options;
		const nextState =
			typeof nextStateOrUpdater === 'function'
				? nextStateOrUpdater(selectionThreads)
				: nextStateOrUpdater;

		setSelectionThreadsState(nextState);

		if (!persist) {
			return;
		}

		if (immediate) {
			void persistSelectionThreads();
		} else {
			scheduleSelectionThreadsPersist();
		}
	};

	setContext('selectionThreadManager', {
		selectionThreadsStore,
		expandedSelectionThreadId,
		updateSelectionThreads,
		persistSelectionThreads
	});

	const clearMessageOutlineHideTimer = () => {
		if (messageOutlineHideTimer) {
			clearTimeout(messageOutlineHideTimer);
			messageOutlineHideTimer = null;
		}
	};

	const revealMessageOutline = () => {
		if ($mobile) {
			return;
		}

		messageOutlineLastUserIntentAt = performance.now();
		messageOutlineVisibleStore.set(true);
		clearMessageOutlineHideTimer();
		messageOutlineHideTimer = setTimeout(() => {
			messageOutlineVisibleStore.set(false);
			messageOutlineHideTimer = null;
		}, MESSAGE_OUTLINE_IDLE_MS);
	};

	const primeMessageOutlineScrollbarDrag = () => {
		messageOutlineScrollbarDragPrimedUntil =
			performance.now() + MESSAGE_OUTLINE_SCROLLBAR_DRAG_PRIME_MS;
	};

	const clearMessageOutlineScrollbarDragPrime = () => {
		messageOutlineScrollbarDragPrimedUntil = 0;
	};

	const shouldRevealMessageOutlineFromScroll = () => {
		const now = performance.now();

		return (
			now - messageOutlineLastUserIntentAt <= MESSAGE_OUTLINE_SCROLL_INTENT_WINDOW_MS ||
			messageOutlineScrollbarDragPrimedUntil >= now
		);
	};

	const isEditableMessageOutlineTarget = (target: EventTarget | null) => {
		if (!(target instanceof HTMLElement)) {
			return false;
		}

		if (target.isContentEditable || target.closest('[contenteditable="true"]')) {
			return true;
		}

		return ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName);
	};

	const handleMessageOutlineWheel = () => {
		revealMessageOutline();
	};

	const handleMessageOutlineTouchMove = () => {
		revealMessageOutline();
	};

	const handleMessageOutlinePointerDown = (event: PointerEvent) => {
		if (!messagesContainerElement || event.target !== messagesContainerElement) {
			return;
		}

		primeMessageOutlineScrollbarDrag();
	};

	const handleMessageOutlineKeydown = (event: KeyboardEvent) => {
		if (!messagesContainerElement || event.defaultPrevented) {
			return;
		}

		if (!MESSAGE_OUTLINE_SCROLL_KEYS.has(event.key)) {
			return;
		}

		if (isEditableMessageOutlineTarget(event.target)) {
			return;
		}

		const activeElement = document.activeElement;
		if (
			activeElement &&
			activeElement !== document.body &&
			!messagesContainerElement.contains(activeElement)
		) {
			return;
		}

		revealMessageOutline();
	};

	setContext<MessageOutlineVisibilityContext>('messageOutlineVisibility', {
		scrollVisibleStore: messageOutlineVisibleStore,
		reveal: revealMessageOutline
	});

	const buildPersistedChatData = (
		historyState,
		messages = createMessagesList(historyState, historyState.currentId),
		persistedSelectionThreads: PersistedSelectionThreads = selectionThreads
	) => ({
		models: selectedModels,
		model_selection_hints: buildPersistedModelSelectionHints(selectedModels),
		history: historyState,
		messages,
		params,
		files: chatFiles,
		assistant: activeAssistant ?? undefined,
		composer_state: buildComposerStatePayload(),
		selectionThreads: persistedSelectionThreads
	});

	$: {
		const currentSystemPrompt = typeof params?.system === 'string' ? params.system : null;
		currentSystemPrompt;
		activeAssistant;

		if (composerStateSyncReady) {
			persistChatSessionState($chatId);
		}
	}

	// Every composer field is named here: Svelte re-runs a block only for what it
	// names itself, not for what buildComposerStatePayload() reads, so toggling web
	// search or a tool used to be saved only by the (wrong) write on leaving the chat.
	$: {
		selectedToolIds;
		toolSelectionTouched;
		selectedSkillIds;
		skillSelectionTouched;
		multiModelDiscussionEnabled;
		webSearchMode;
		webSearchModeSource;
		imageGenerationEnabled;
		imageGenerationOptions;
		codeInterpreterEnabled;
		reasoningEffort;
		maxThinkingTokens;
		hermesOptions;
		composerStateSyncReady;
		persistChatComposerState($chatId);
	}

	// 正向同步: Controls(params) → ThinkingControl(reasoningEffort/maxThinkingTokens)
	$: {
		const paramEffort = normalizeReasoningEffortValue(params?.reasoning_effort ?? null);
		const paramTokens = normalizeThinkingTokenValue(params?.max_thinking_tokens ?? null);
		const resolvedModelIds = getResolvedSelectedModelIds();
		const singleModel = getSingleSelectedReasoningModel();
		const defaultEffort = getModelDefaultReasoningEffort(singleModel);
		const hasSingleModelSelection = resolvedModelIds.length === 1 && !!singleModel;

		if (resolvedModelIds.length !== 1) {
			if (paramEffort !== null || paramTokens !== null) {
				setSharedReasoningState({ effort: null, tokens: null });
			} else {
				syncReasoningUiState(null, null);
			}
		} else if (hasSingleModelSelection && defaultEffort !== null && paramEffort === null && paramTokens === null) {
			setSharedReasoningState({ effort: defaultEffort, tokens: null });
		} else if (paramTokens !== null && paramTokens > 0) {
			setSharedReasoningState({ effort: null, tokens: paramTokens, syncParams: false });
		} else {
			syncReasoningUiState(paramEffort, paramTokens);
		}
	}

	$: {
		const selectionKey = getResolvedSelectedModelIds().join('|');
		if (!reasoningSelectionTrackingReady) {
			lastReasoningSelectionKey = selectionKey;
		} else if (selectionKey !== lastReasoningSelectionKey) {
			lastReasoningSelectionKey = selectionKey;
			applyReasoningSelectionDefaults();
		}
	}

	// What the user had picked before a selected model switched web search off
	// (its own ENABLE_WEB_SEARCH_TOOL, or a hermes agent model): deselecting that
	// model brings the choice back instead of the default.
	let webSearchStateBeforeModelOff: { mode: WebSearchMode; source: WebSearchModeSource } | null =
		null;

	// Puts the composer on the mode the selected models call for, unless the user
	// picked one; a model that turns web search off wins over the user's pick.
	const syncWebSearchModeWithSelection = () => {
		const selectionDrivenState = webSearchSelectionSyncReady
			? getSelectionDrivenWebSearchState()
			: null;
		if (!selectionDrivenState) {
			return;
		}

		let nextState = webSearchModeSource === 'user' ? null : selectionDrivenState;
		if (selectionDrivenState.source === 'model' && selectionDrivenState.mode === 'off') {
			if (webSearchModeSource === 'user') {
				webSearchStateBeforeModelOff = { mode: webSearchMode, source: 'user' };
			}
			nextState = selectionDrivenState;
		} else if (webSearchStateBeforeModelOff) {
			nextState = webSearchStateBeforeModelOff;
			webSearchStateBeforeModelOff = null;
		}

		if (
			nextState &&
			(webSearchMode !== nextState.mode || webSearchModeSource !== nextState.source)
		) {
			webSearchMode = nextState.mode;
			webSearchModeSource = nextState.source;
			persistChatComposerState();
		}
	};

	$: {
		// Svelte re-runs a block only for what the block itself names, not for what
		// the functions it calls read: without the selection and the model list here,
		// switching models (say from hermes-agent to another one) left the composer
		// on the mode of the previous model.
		selectedModelIds;
		modelsMap;
		$config;
		$user;
		webSearchSelectionSyncReady;
		webSearchMode;
		webSearchModeSource;

		syncWebSearchModeWithSelection();
	}

	// 加载某个已存在对话的统一入口。响应式块(chatIdProp 值变化)与 afterNavigate
	// (chatIdProp 值未变但发生了真实导航,如新对话后点回同一对话)共用此函数,
	// 保证 token 去重、失败回退、loading 复位等保障逻辑只有一份。
	const requestChatLoad = (targetChatId: string) => {
		cloudDraftOpenKey = '';
		cloudDraftOpenToken = -1;
		cloudDraftOpenChatId = '';
		cloudDraftOpenUserId = '';
		initializedChatToken = -1;
		initializedChatId = '';
		void cloudDraft?.close?.({ flush: true });
		lastRequestedChatIdProp = targetChatId;
		const loadToken = ++activeChatLoadToken;
		const failed = async () => {
			if (loadToken !== activeChatLoadToken || targetChatId !== chatIdProp) return;
			// The home page initializes only when the shared ID is empty. Keeping a
			// failed ID here leaves an empty composer saving to a missing chat (401).
			initializedChatToken = -1;
			initializedChatId = '';
			composerStateSyncReady = false;
			webSearchSelectionSyncReady = false;
			composerStatePersister.cancel(targetChatId);
			chat = null;
			persistedChatSnapshot = null;
			if ($chatId === targetChatId) chatId.set('');
			toast.error(
				$i18n.t(
					'This chat could not be opened. It may have been deleted, or the server could not be reached.'
				)
			);
			await goto('/');
		};

		(async () => {
			loading = true;
			cancelPendingAutoScrollFrames();
			composerStateSyncReady = false;
			resetReasoningSelectionTracking();
			webSearchSelectionSyncReady = false;
			webSearchStateBeforeModelOff = null;

			prompt = '';
			files = [];
			selectedToolIds = [];
			toolSelectionTouched = false;
			toolAutoSelectActive = false;
			selectedSkillIds = [];
			skillSelectionTouched = false;
			hasPersistedComposerState = false;
			webSearchMode = getPreferredDefaultWebSearchMode();
			webSearchModeSource = 'default';
			imageGenerationEnabled = false;
			imageGenerationOptions = {};
			rememberedImageConfig = null;
			reasoningEffort = null;
			maxThinkingTokens = null;

			try {
				const loaded = await loadChat(targetChatId, loadToken);

				// 已被更新的加载请求取代：loading 与状态交给最新加载管理，这里直接退出
				if (loadToken !== activeChatLoadToken) {
					return;
				}

				// 加载失败：提示并跳转首页（保持 loading 直至卸载，避免空视图闪烁）。
				// 不回滚 lastRequestedChatIdProp：与下方 catch 同理，回滚会让响应式块在 goto 完成前
				// 立即用同一 id 重跑，接口快速失败时陷入重复请求与重复提示；到首页后 chatIdProp 为空，
				// 守卫自然复位，再点该对话即可重试。
				if (!loaded) {
					await failed();
					return;
				}

				// 目标已切换（如已导航到首页/新对话）：复位 loading 与守卫，避免视图卡在 loading
				if (targetChatId !== chatIdProp) {
					lastRequestedChatIdProp = '';
					loading = false;
					composerStateSyncReady = true;
					webSearchSelectionSyncReady = true;
					return;
				}

				if (!hasPersistedComposerState) {
					restoreChatSessionState(targetChatId);
				}

				const input = readChatInputState(targetChatId);
				restoreChatInputDraft(input);

				loading = false;
				liveChatSync.requestMissed();
				await tick();
				if (loadToken !== activeChatLoadToken || targetChatId !== chatIdProp) return;
				scrollToBottomImmediately();
				const chatInput = document.getElementById('chat-input');
				chatInput?.focus();
				initializedChatToken = loadToken;
				initializedChatId = targetChatId;
				composerStateSyncReady = true;
				webSearchSelectionSyncReady = true;
				initializeReasoningSelectionTracking();
			} catch (error) {
				console.error('[Chat] Failed to load chat', targetChatId, error);
				await failed();
			}
		})();
	};

	$: if (!chatIdProp) {
		lastRequestedChatIdProp = '';
	} else if (lastRequestedChatIdProp !== chatIdProp) {
		// 仅在 chatIdProp(来自 $page.params.id)值发生变化时加载。
		// "chatIdProp 值未变但需重载"的场景(如新对话后点回同一对话)交给下方 afterNavigate 处理,
		// 不在此处用 $chatId/pathname 等异步状态做判断 —— 响应式块会在中间态被触发,导致竞态。
		requestChatLoad(chatIdProp);
	}

	// 处理"chatIdProp 值未变但发生了真实导航"的场景:
	// 在 /c/X 上点"新对话"时,initNewChat 用浅路由 replaceState 把地址栏改为 /,
	// 但 route params 不变(chatIdProp 仍为 X),$chatId 被清空、显示新对话页。
	// 随后再点同一对话 X(href="/c/X"),SvelteKit 发生真实导航,但 params.id 值仍是 X,
	// chatIdProp 不变 → 上方响应式块不会触发。
	// afterNavigate 在真实导航(enter/goto/link/popstate/form)完成后执行,组件挂载时也会立即执行一次;
	// 浅路由 replaceState/pushState 是 "without navigating",不会触发它 ——
	// 因此"点新对话"(浅路由)不会进入这里,不会误把刚清空的对话又加载回来(规避了之前的竞态)。
	// 组件挂载时的那次:首次加载已由响应式块发起(loading=true 或 $chatId 已等于 chatIdProp),会被下方条件拦截。
	// 触发时机点 $chatId / 路由状态均已稳定(无响应式中间态),可安全按需补发加载。
	afterNavigate(() => {
		// 当前停在某个对话路由、且该对话尚未被加载(被新对话清空,$chatId 与之不一致)时,补发一次加载。
		// !loading 避免与响应式块/进行中的加载重复触发。
		if (chatIdProp && lastRequestedChatIdProp === chatIdProp && $chatId !== chatIdProp && !loading) {
			requestChatLoad(chatIdProp);
		} else if (chatLandingReady) {
			void checkLandingDraftAndPrompt();
		}
	});

	$: if (selectedModels) {
		saveSessionSelectedModels();
	}

	const saveSessionSelectedModels = () => {
		if (!getNewChatStateInheritanceEnabled()) {
			removeSessionSelectedModels();
			return;
		}
		if (selectedModels.length === 0 || (selectedModels.length === 1 && selectedModels[0] === '')) {
			return;
		}
		const scopedKey = getSelectedModelsStorageKey();
		const legacyKey = getLegacySelectedModelsStorageKey();
		sessionStorage.setItem(scopedKey, JSON.stringify(selectedModels));
		if (legacyKey !== scopedKey) {
			sessionStorage.removeItem(legacyKey);
		}
	};

	// When models finish loading after page refresh, restore selection from sessionStorage
	// (initNewChat may have run before models were available, causing modelsMap validation to clear the selection)
	// Skip restoration when freshChatActive is true — the empty selection is intentional.
	$: if (
		modelsMap.size > 0 &&
		!chatIdProp &&
		!freshChatActive &&
		getNewChatStateInheritanceEnabled() &&
		(selectedModels.length === 0 || (selectedModels.length === 1 && selectedModels[0] === ''))
	) {
		const scopedKey = getSelectedModelsStorageKey();
		const legacyKey = getLegacySelectedModelsStorageKey();
		const { value, usedLegacy } = readStorageItem(sessionStorage, scopedKey, legacyKey);
		if (value) {
			try {
				const stored = JSON.parse(value);
				const resolvedStored = Array.isArray(stored)
					? resolveAvailableChatModelSelectionValues($models, stored)
					: { values: [], droppedUnavailable: false };
				const valid = resolvedStored.values;
				if (valid.length > 0) {
					selectedModels = valid;
					if (usedLegacy) {
						migrateStorageItem(sessionStorage, scopedKey, legacyKey, value);
					}
				} else if (resolvedStored.droppedUnavailable) {
					removeSessionSelectedModels();
				}
			} catch {}
		}
	}

	$: if ($tools && (atSelectedModel || selectedModels)) {
		modelsMap;
		multiModelDiscussionEnabled;
		hermesOptions;
		toolAutoSelectActive;
		hasPersistedComposerState;
		toolSelectionTouched;
		loading;
		$config?.hermes_agent_model_ids;
		setToolIds();
	}

	$: if ($user && $skillsStore && (atSelectedModel || selectedModels)) {
		setSkillIds();
	}

	$: if ($skillsStore?.length) {
		const filteredSkillIds = filterVisibleSkillIds(selectedSkillIds);
		if (!arraysEqual(filteredSkillIds, selectedSkillIds)) {
			selectedSkillIds = filteredSkillIds;
		}
	}

	const setToolIds = async () => {
		if (!$tools) {
			const loadedTools = await getTools(localStorage.token).catch(() => null);
			if (Array.isArray(loadedTools)) {
				tools.set(loadedTools);
			}
		}

		if (loading || hasPersistedComposerState || toolSelectionTouched || !Array.isArray($tools)) {
			return;
		}

		const modelsList = Array.isArray(selectedModels) ? selectedModels : [];
		const singleModelId =
			!atSelectedModel && modelsList.length === 1 ? `${modelsList[0] ?? ''}`.trim() : '';
		const hasEmptySelection = !atSelectedModel && modelsList.length === 1 && !singleModelId;
		const multi =
			(modelsList.length !== 1 && !atSelectedModel) ||
			hasEmptySelection ||
			(multiModelDiscussionEnabled && !atSelectedModel) ||
			hermesOptions?.dispatch === 'discuss';
		const model = multi ? null : (atSelectedModel ?? getModelById(singleModelId) ?? null);

		const nextToolIds = resolveAutoToolIds({
			current: selectedToolIds,
			model: model as AutoToolModelLike | null,
			multi,
			tools: $tools,
			hermesModelIds: $config?.hermes_agent_model_ids,
			autoVault: toolAutoSelectActive
		});

		if (!sameIds(nextToolIds, selectedToolIds)) {
			selectedToolIds = nextToolIds;
		}
	};

	let isLoadingSkills = false;
	let hasResolvedSkills = false;
	const setSkillIds = async () => {
		if (!$user || !localStorage.token) {
			return;
		}

		if (!hasResolvedSkills && (!$skillsStore || $skillsStore.length === 0)) {
			if (isLoadingSkills) {
				return;
			}
			isLoadingSkills = true;
			try {
				const latestSkills = (await getSkills(localStorage.token).catch(() => null)) ?? [];
				hasResolvedSkills = true;
				// 关键：仅在内容真正变化时 set，避免写入新数组引用触发响应式循环
				const current = $skillsStore ?? [];
				const changed =
					latestSkills.length !== current.length ||
					latestSkills.some((s, i) => s?.id !== current[i]?.id);
				if (changed) {
					skillsStore.set(latestSkills);
				}
				if (latestSkills.length === 0 && selectedSkillIds.length > 0) {
					selectedSkillIds = [];
				}
			} finally {
				isLoadingSkills = false;
			}
		}

		// 仅当用户在当前对话手动调整过技能选择时才跳过默认值；
		// 「未手动调整」语义上等于「使用默认全部技能」，即使有持久化状态也需重算，
		// 以保证 UI 勾选与实际请求一致（含从旧对话恢复的场景）。
		if (skillSelectionTouched) {
			return;
		}

		if (selectedModels.length !== 1 && !atSelectedModel) {
			return;
		}

		const model = atSelectedModel ?? getModelById(selectedModels[0]);
		if (model) {
			// 默认勾选全部已安装技能（或模型配置的技能集），用户可在当前对话手动取消。
			selectedSkillIds = getDefaultSkillIds(model);
		}
	};

	const armOverviewNavigationEnd = (delay = 450) => {
		if (_overviewNavigationTimer !== null) {
			clearTimeout(_overviewNavigationTimer);
		}

		_overviewNavigationTimer = setTimeout(() => {
			overviewNavigationInFlight = false;
			_overviewNavigationTimer = null;
		}, delay);
	};

	const showMessage = async (
		message,
		options: {
			source?: 'overview' | 'default';
		} = {}
	) => {
		const _chatId = $chatId;
		let _messageId = message.id;
		const isOverviewSource = options.source === 'overview';

		let messageChildrenIds = [];
		if (_messageId === null) {
			messageChildrenIds = Object.keys(history.messages).filter(
				(id) => history.messages[id].parentId === null
			);
		} else {
			messageChildrenIds = history.messages[_messageId].childrenIds;
		}

		while (messageChildrenIds.length !== 0) {
			_messageId = messageChildrenIds.at(-1);
			messageChildrenIds = history.messages[_messageId].childrenIds;
		}

		history.currentId = _messageId;
		if (isOverviewSource) {
			overviewPinnedMessageId = message.id;
			overviewNavigationInFlight = true;
			armOverviewNavigationEnd();
		} else {
			overviewPinnedMessageId = null;
		}
		overviewFocusedMessageId.set(message.id);

		await tick();
		await tick();
		await tick();

		const messageElement = document.getElementById(`message-${message.id}`);
		if (messageElement) {
			messageElement.scrollIntoView({ behavior: 'smooth' });
		}

		await tick();
		saveChatHandler(_chatId, history);
	};

	// A search hit or a bookmark opens the chat at its message ($pendingMessageReveal,
	// set before navigating). The branch on screen is kept when the message is on it;
	// otherwise the chat switches to the newest branch through that message.
	let revealMessageId: string | null = null;
	let revealMessageChatId = '';
	let revealingMessage = false;
	let revealFlashTimer: ReturnType<typeof setTimeout> | null = null;

	const isOnBranchOnScreen = (messageId: string) => {
		const seen = new Set<string>();
		let id = history?.currentId ?? null;
		while (id && !seen.has(id)) {
			if (id === messageId) return true;
			seen.add(id);
			id = history.messages?.[id]?.parentId ?? null;
		}
		return false;
	};

	const flashMessage = (element: HTMLElement) => {
		document
			.querySelectorAll('.halo-message-flash')
			.forEach((node) => node.classList.remove('halo-message-flash'));
		element.classList.add('halo-message-flash');
		if (revealFlashTimer) clearTimeout(revealFlashTimer);
		revealFlashTimer = setTimeout(() => {
			element.classList.remove('halo-message-flash');
			revealFlashTimer = null;
		}, 2200);
	};

	const revealPendingMessage = async () => {
		const target = $pendingMessageReveal;
		if (!target || revealingMessage || loading || target.chatId !== $chatId) return;
		pendingMessageReveal.set(null);
		if (!history?.messages?.[target.messageId]) return;

		revealingMessage = true;
		const _chatId = $chatId;
		try {
			if (!isOnBranchOnScreen(target.messageId)) {
				let leafId = target.messageId;
				let childrenIds = history.messages[leafId]?.childrenIds ?? [];
				while (childrenIds.length > 0 && history.messages[childrenIds.at(-1)]) {
					leafId = childrenIds.at(-1);
					childrenIds = history.messages[leafId]?.childrenIds ?? [];
				}
				history.currentId = leafId;
				history = history;
				saveChatHandler(_chatId, history);
			}
			// Messages renders only the last few messages until scrolled up; this widens it.
			revealMessageId = target.messageId;
			revealMessageChatId = _chatId;
			await tick();
			// After the load's own scroll to the bottom has run.
			await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
			if ($chatId !== _chatId) return;

			const scrollToTarget = () => {
				const element = document.getElementById(`message-${target.messageId}`);
				if (!element) return null;
				cancelPendingAutoScrollFrames();
				userHasScrolled = true;
				autoScroll = false;
				element.scrollIntoView({ block: 'center' });
				return element;
			};
			const element = scrollToTarget();
			if (element) {
				flashMessage(element);
				// Messages above it may still be laying out (deferred rendering); settle once more.
				setTimeout(() => {
					if ($chatId === _chatId && !autoScroll) scrollToTarget();
				}, 320);
			}
		} finally {
			revealingMessage = false;
		}
	};

	$: if ($pendingMessageReveal && $pendingMessageReveal.chatId === $chatId && !loading) {
		void revealPendingMessage();
	}
	$: if (revealMessageId && revealMessageChatId !== $chatId) {
		revealMessageId = null;
	}

	const applyDiscussionEvent = (message: any, data: any) => {
		if (!message || !data || typeof data !== 'object') {
			return;
		}

		if (data.state && typeof data.state === 'object') {
			message.discussion = structuredClone(data.state);
			return;
		}

		const discussion = message.discussion ?? {
			enabled: true,
			status: data.status ?? 'running',
			participants: [],
			rounds: [],
			updatedAt: Math.floor(Date.now() / 1000)
		};

		if (data.status) {
			discussion.status = data.status;
		}
		if (data.participants) {
			discussion.participants = data.participants;
		}
		if (data.finalModel) {
			discussion.finalModel = data.finalModel;
		}
		if (data.strategy) {
			discussion.strategy = data.strategy;
		}
		discussion.updatedAt = Math.floor(Date.now() / 1000);
		message.discussion = discussion;
	};

	const notifyHistoryUpdated = () => {
		// Socket handlers mutate nested message objects; invalidate the top-level binding
		// so child message components re-render immediately.
		history = history;
	};

	// A streaming reply arrives one socket event per token, and every commit re-rendered the
	// whole visible conversation. The message objects are still updated per event (the text,
	// the spoken sentences); only telling Svelte is collected, once per animation frame (or
	// 100 ms: frames stop while the page is hidden). A commit that is not `streaming` (the end
	// of a reply, an error, files, a stop) goes at once and takes the collected ones with it;
	// switching chats and leaving flush too.
	const pendingHistoryCommits = new Map<string, any>();
	let historyCommitFrame = 0;
	let historyCommitTimer: ReturnType<typeof setTimeout> | null = null;

	const flushHistoryCommits = () => {
		if (historyCommitFrame && typeof cancelAnimationFrame === 'function') {
			cancelAnimationFrame(historyCommitFrame);
		}
		if (historyCommitTimer) clearTimeout(historyCommitTimer);
		historyCommitFrame = 0;
		historyCommitTimer = null;
		if (pendingHistoryCommits.size === 0) return;
		const pending = [...pendingHistoryCommits.values()];
		pendingHistoryCommits.clear();
		let committed = false;
		for (const message of pending) {
			if (message?.id && history.messages[message.id]) {
				history.messages[message.id] = message;
				committed = true;
			}
		}
		if (!committed) return;
		notifyHistoryUpdated();
		if (shouldAutoScrollOnStreaming()) {
			scrollToBottom();
		}
	};

	const scheduleHistoryCommit = (message: any) => {
		pendingHistoryCommits.set(message.id, message);
		if (!historyCommitFrame && typeof requestAnimationFrame === 'function') {
			historyCommitFrame = requestAnimationFrame(flushHistoryCommits);
		}
		historyCommitTimer ??= setTimeout(flushHistoryCommits, 100);
	};

	const commitHistoryMessage = (message: any, { streaming = false } = {}) => {
		if (!message?.id || !history.messages[message.id]) {
			return message;
		}

		if (streaming) {
			scheduleHistoryCommit(message);
			return message;
		}

		pendingHistoryCommits.delete(message.id);
		history.messages[message.id] = message;
		notifyHistoryUpdated();
		flushHistoryCommits();
		return message;
	};

	// A chat deleted elsewhere (another tab, the phone) while this page shows it: the
	// page used to read it again every few seconds for as long as it stayed open, each
	// read a 401, and kept showing it. Stop, say so, and go to a new chat - as opening
	// a deleted chat does.
	let goneChatId = '';
	const liveChatSync = createChatSync({
		getKey: () =>
			$user?.id && !loading && !pendingHistorySaves && !$temporaryChatEnabled &&
			$chatId && $chatId !== 'local' && $chatId !== goneChatId
				? `${$user?.id}:${$chatId}:${activeChatLoadToken}:${chatSyncRevision}:${$page.url.pathname}`
				: null,
		read: async (signal) => {
			const id = $chatId;
			const before = structuredClone(history);
			const [snapshot, context] = await Promise.all([
				getChatById(localStorage.token, id, { signal }),
				getChatContextById(localStorage.token, id, { signal }).catch(() => null)
			]);
			return { snapshot, context, before };
		},
		apply: ({ snapshot, context, before }) => {
			if (!snapshot?.chat?.history?.messages) return;
			clearResponseAnimationControllers();
			history = reconcileChatHistory(
				history, snapshot.chat.history, before, persistedChatSnapshot?.history, mergeMessageFiles
			);
			chat = snapshot;
			// Only the history was refreshed. Keep the baseline of local composer
			// settings/files so an unchanged control cannot undo another device's edit.
			persistedChatSnapshot = {
				...(persistedChatSnapshot ?? structuredClone(snapshot.chat)),
				history: structuredClone(snapshot.chat.history)
			};
			chatTitle.set(snapshot.chat.title);
			if (context) {
				tags = context.tags ?? [];
				taskIds = context.task_ids ?? [];
				// A save can precede task registration; leave unfinished placeholders
				// alone here. Only initial navigation classifies abandoned requests.
				activeChatIds.update((ids) => {
					const next = new Set(ids);
					if (taskIds.length) next.add($chatId);
					else next.delete($chatId);
					return next;
				});
				void responseStops.settle(taskIds);
				if (!taskIds.length) void drainQueuedMessage($chatId);
			}
			if (shouldAutoScrollOnStreaming()) scrollToBottom();
		},
		onError: (error) => {
			// A transient network failure must leave the current page intact.
			if (!isChatGone(error) || !$chatId || $chatId === goneChatId) return;
			goneChatId = $chatId;
			toast.info($i18n.t('This chat was deleted elsewhere.'));
			// Clear it first: the new chat page mounting next would otherwise still see the
			// deleted id, read it once more and say so twice (and the Hub would keep it as
			// the chat to reopen).
			chatId.set('');
			void goto('/');
		}
	});

	const chatEventHandler = async (event, cb) => {
		if (event.chat_id === $chatId) {
			const eventChatId = $chatId;
			const eventLoadToken = activeChatLoadToken;
			if (!acceptChatEvent(event.event_id)) return;
			await tick();
			if (eventChatId !== $chatId || eventLoadToken !== activeChatLoadToken) return;
			if (event?.data?.type === 'chat:reload') {
				liveChatSync.request();
				return;
			}
			let message = history.messages[event.message_id];
			if (!message) {
				// A reply this page has not loaded yet (a turn the server started,
				// e.g. after a runner's notification). An approval for it answered
				// "not here" at once, so the backend asks again in two seconds -
				// after the reload below has brought the message and its dialog -
				// instead of holding the whole approval window and then denying.
				if (event?.data?.type === 'hermes:approval' && typeof cb === 'function') {
					cb(null);
				}
				liveChatSync.request();
				return;
			}

			if (message) {
				const type = event?.data?.type ?? null;
				const data = event?.data?.data ?? null;
				let shouldCommitMessage = true;

				if (type === 'task-cancelled') {
					message.done = true;
					message.stopped = true;
					message.stoppedByUser = true;
					ownedResponseMessageIds.delete(message.id);
					liveChatSync.request();
				} else if (
					isResponseStopped(message) &&
					[
						'chat:message:delta',
						'message',
						'chat:message',
						'replace',
						'chat:message:files',
						'files',
						'chat:message:follow_ups',
						'source',
						'citation',
						'status'
					].includes(type)
				) {
					return;
				} else if (type === 'status') {
					if (message?.statusHistory) {
						message.statusHistory.push(data);
					} else {
						message.statusHistory = [data];
					}
				} else if (type === 'discussion') {
					applyDiscussionEvent(message, data);
					if (shouldAutoScrollOnStreaming()) {
						scrollToBottom();
					}
				} else if (type === 'chat:completion') {
					await chatCompletionEventHandler(data, message, event.chat_id);
					shouldCommitMessage = false;
				} else if (type === 'chat:message:delta' || type === 'message') {
					getResponseAnimationController(message).enqueue(data.content ?? '');
				} else if (type === 'chat:message' || type === 'replace') {
					await releaseResponseAnimationController(message.id, { flush: false });
					message.content = data.content;
				} else if (type === 'chat:message:files' || type === 'files') {
					message.files = mergeMessageFiles(message.files, data.files ?? []);
					if (shouldAutoScrollOnStreaming()) {
						scrollToBottom();
					}
				} else if (type === 'chat:message:html_card') {
					// 「生成 HTML 卡片」 asked for under this reply: where its card stands (utils/message_card.py)
					message.htmlCard = data;
				} else if (type === 'chat:message:follow_ups') {
					message.followUps = data?.follow_ups ?? [];
					if (shouldAutoScrollOnStreaming()) {
						scrollToBottom();
					}
				} else if (type === 'chat:title') {
					chatTitle.set(data);
				} else if (type === 'chat:tags') {
					chat = await getChatById(localStorage.token, $chatId);
					allTags.set(await getAllTags(localStorage.token));
				} else if (type === 'source' || type === 'citation') {
					if (data?.type === 'code_execution') {
						// Code execution; update existing code execution by ID, or add new one.
						if (!message?.code_executions) {
							message.code_executions = [];
						}

						const existingCodeExecutionIndex = message.code_executions.findIndex(
							(execution) => execution.id === data.id
						);

						if (existingCodeExecutionIndex !== -1) {
							message.code_executions[existingCodeExecutionIndex] = data;
						} else {
							message.code_executions.push(data);
						}

						message.code_executions = message.code_executions;
					} else {
						// Regular source.
						if (message?.sources) {
							message.sources.push(data);
						} else {
							message.sources = [data];
						}
					}
				} else if (type === 'notification') {
					const toastType = data?.type ?? 'info';
					const toastContent = data?.content ?? '';

					if (toastType === 'success') {
						toast.success(toastContent);
					} else if (toastType === 'error') {
						toast.error(toastContent);
					} else if (toastType === 'warning') {
						toast.warning(toastContent);
					} else {
						toast.info(toastContent);
					}
				} else if (type === 'confirmation') {
					eventCallback = cb;

					eventConfirmationInput = false;
					showEventConfirmation = true;

					eventConfirmationTitle = data.title;
					eventConfirmationMessage = data.message;
				} else if (type === 'hermes:approval') {
					// The backend re-asks every tab until one answers, so the same
					// request can arrive again: keep the dialog, refresh the callback.
					hermesApprovalCallback = cb;
					hermesApprovalRequest = data;
					showHermesApproval = true;
					shouldCommitMessage = false;
				} else if (type === 'hermes:approval:resolved') {
					// Answered from another tab (or timed out server-side).
					if (hermesApprovalRequest?.request_id === data?.request_id &&
						(!data?.run_id || hermesApprovalRequest?.run_id === data.run_id)) {
						showHermesApproval = false;
						hermesApprovalRequest = null;
						hermesApprovalCallback = null;
					}
					shouldCommitMessage = false;
				} else if (type === 'input') {
					eventCallback = cb;

					eventConfirmationInput = true;
					showEventConfirmation = true;

					eventConfirmationTitle = data.title;
					eventConfirmationMessage = data.message;
					eventConfirmationInputPlaceholder = data.placeholder;
					eventConfirmationInputValue = data?.value ?? '';
				} else {
					// no-op: unknown event type
				}

				if (shouldCommitMessage) {
					commitHistoryMessage(message, {
						streaming: type === 'chat:message:delta' || type === 'message'
					});
				}
			}
		}
	};

	const onMessageHandler = async (event: {
		origin: string;
		data: { type: string; text: string };
	}) => {
		if (event.origin !== window.origin) {
			return;
		}

		// Replace with your iframe's origin
		if (event.data.type === 'input:prompt') {
			console.debug(event.data.text);

			const inputElement = document.getElementById('chat-input');

			if (inputElement) {
				prompt = event.data.text;
				inputElement.focus();
			}
		}

		if (event.data.type === 'action:submit') {
			console.debug(event.data.text);

			if (prompt !== '') {
				await tick();
				submitPrompt(prompt);
			}
		}

		if (event.data.type === 'input:prompt:submit') {
			console.debug(event.data.text);

			if (event.data.text !== '') {
				await tick();
				submitPrompt(event.data.text);
			}
		}
	};

	// `before`: the text goes in front of what is typed already (a runner command), not over it.
	const onSetInputHandler = async (event: CustomEvent<{ prompt: string; before?: boolean }>) => {
		const text = event?.detail?.prompt ?? '';
		if (!text) {
			return;
		}

		prompt = event.detail.before ? `${text}${prompt.replace(text, '').trimStart()}` : text;
		await tick();

		const chatInput = document.getElementById('chat-input');
		chatInput?.focus();
	};

	// An image to edit — "改这张" on a reply's image, or "发到对话" in the image
	// studio — goes into the message box as an attachment with image generation
	// on, so the next message edits it.
	const attachImageForEditing = async (fileId: string, name = '') => {
		const file = chatImageFileFromHandoff({ fileId, name }, WEBUI_API_BASE_URL);
		if (!files.some((item) => item?.type === 'image' && extractChatImageFileId(item) === fileId)) {
			files = [...files, file];
		}
		if (canUseChatImageGeneration() && !imageGenerationEnabled) {
			imageGenerationEnabled = true;
			persistChatComposerState();
		}
		await tick();
		document.getElementById('chat-input')?.focus();
	};

	const onEditImageHandler = (event: CustomEvent<ChatEditImageDetail>) => {
		const fileId = event?.detail?.fileId ?? '';
		if (fileId) void attachImageForEditing(fileId, event.detail.name ?? '');
	};

	// $chatId 被清空(侧栏删掉/归档当前对话、进入助手场景、Channel 页……)时开一个新对话。
	// 订阅时会立刻拿到当前值,所以首次挂载在 / 上也是从这里进入 initNewChat。
	const onChatIdCleared = async (value: string) => {
		if (chatIdProp || value || clearingChatIdForNewChat) {
			return;
		}
		const loadToken = activeChatLoadToken;
		await tick(); // Wait for DOM updates
		// A previous page's queued reset must not erase the chat being opened.
		if (
			chatIdProp || $chatId || clearingChatIdForNewChat || loadToken !== activeChatLoadToken
		) return;
		await initNewChat();
	};

	onMount(async () => {
		cleanUpPerChatOnce();
		window.addEventListener('pagehide', flushStoredComposerOnPageHide);
		document.addEventListener('visibilitychange', flushStoredComposerWhenHidden);
		window.addEventListener('message', onMessageHandler);
		window.addEventListener('chat:set-input', onSetInputHandler as EventListener);
		window.addEventListener(CHAT_EDIT_IMAGE_EVENT, onEditImageHandler as EventListener);
		window.addEventListener('keydown', handleMessageOutlineKeydown, true);
		window.addEventListener('pointerup', clearMessageOutlineScrollbarDragPrime, true);
		window.addEventListener('pointercancel', clearMessageOutlineScrollbarDragPrime, true);
		cleanupLiveChatSync = subscribeChatSync({
			socketStore: socket,
			onEvent: chatEventHandler,
			refresh: liveChatSync.request,
			window,
			document,
			isQuiet: () =>
				Boolean($socket?.connected) &&
				!(Array.isArray(taskIds) && taskIds.length > 0) &&
				!Object.values(history?.messages ?? {}).some((message: any) => message?.done === false)
		});

		if (!chatIdProp && !$chatId) {
			chatIdUnsubscriber = chatId.subscribe(onChatIdCleared);
		} else if (chatIdProp) {
			if ($temporaryChatEnabled) {
				await goto('/');
			}
		}

		if (!chatIdProp) {
			toolAutoSelectActive = true;
			if (getNewChatStateInheritanceEnabled()) {
				const input = readChatInputState(chatIdProp);
				restoreChatInputDraft(input);
				restoreChatSessionState(chatIdProp);
			} else {
				clearNewChatStateCache();
			}
			composerStateSyncReady = true;
			webSearchSelectionSyncReady = true;
		}

		showControlsUnsubscriber?.();
		showControlsUnsubscriber = showControls.subscribe(async (value) => {
			if (controlPane && !$mobile) {
				try {
					if (value) {
						await controlPaneComponent.openPane();
					} else {
						controlPane.collapse();
					}
				} catch (e) {
					// ignore
				}
			}

			if (!value) {
				showCallOverlay.set(false);
				showOverview.set(false);
				showArtifacts.set(false);
				citationPane.set(null);
			}
		});

		selectedAssistantSceneUnsubscriber = selectedAssistantScene.subscribe((assistantScene) => {
			if (assistantScene && activeAssistant) {
				deactivateAssistant();
			}

			if (
				assistantScene?.id &&
				!chatIdProp &&
				!$chatId &&
				JSON.stringify(selectedModels) !== JSON.stringify([assistantScene.id])
			) {
				selectedModels = [assistantScene.id];
			}
		});

		const chatInput = document.getElementById('chat-input');
		chatInput?.focus();

		if (chatDestroyed) {
			// destroyed while the mount above was still waiting (temporary chat → goto('/'))
			showControlsUnsubscriber?.();
			selectedAssistantSceneUnsubscriber?.();
			chatIdUnsubscriber?.();
			return;
		}

		if ($models.length === 0) {
			void ensureModels(localStorage.token, { reason: 'chat' }).catch((error) => {
				toast.error(`${$i18n.t('Failed to load models')}: ${describeModelsError(error)}`, {
					id: MODELS_ERROR_TOAST_ID
				});
			});
		}

		// Restore follow mode when the bottom sentinel becomes visible again.
		await tick();
		if (chatDestroyed) return;
		if (scrollSentinel && messagesContainerElement) {
			scrollObserver = new IntersectionObserver(
				([entry]) => {
					if (entry.isIntersecting) {
						userHasScrolled = false;
						autoScroll = true;
					} else if (
						!isAutoScrolling &&
						(userHasScrolled ||
							!isStreamingResponseActive() ||
							!($settings?.enableAutoScrollOnStreaming ?? true))
					) {
						autoScroll = false;
					}
				},
				{ root: messagesContainerElement, threshold: 0 }
			);
			scrollObserver.observe(scrollSentinel);
		}
	});

	onDestroy(() => {
		chatDestroyed = true;
		cloudDraftOpenKey = '';
		cloudDraftOpenToken = -1;
		cloudDraftOpenChatId = '';
		cloudDraftOpenUserId = '';
		initializedChatToken = -1;
		initializedChatId = '';
		void cloudDraft?.close?.({ flush: true });
		flushHistoryCommits();
		activeChatLoadToken++;
		composerStateSyncReady = false;
		liveChatSync.dispose();
		cleanupLiveChatSync?.();
		chatIdUnsubscriber?.();
		selectedAssistantSceneUnsubscriber?.();
		showControlsUnsubscriber?.();
		clearMessageOutlineHideTimer();
		messageOutlineVisibleStore.set(false);
		if (selectionThreadsPersistTimeout) {
			clearTimeout(selectionThreadsPersistTimeout);
			selectionThreadsPersistTimeout = null;
		}
		void composerStatePersister.flush();
		scrollObserver?.disconnect();
		cancelScheduledScrollToBottom();
		clearResponseAnimationControllers();
		overviewPinnedMessageId = null;
		overviewNavigationInFlight = false;
		overviewFocusedMessageId.set(null);
		flushStoredComposer();
		window.removeEventListener('pagehide', flushStoredComposerOnPageHide);
		document.removeEventListener('visibilitychange', flushStoredComposerWhenHidden);
		window.removeEventListener('message', onMessageHandler);
		window.removeEventListener('chat:set-input', onSetInputHandler as EventListener);
		window.removeEventListener(CHAT_EDIT_IMAGE_EVENT, onEditImageHandler as EventListener);
		window.removeEventListener('keydown', handleMessageOutlineKeydown, true);
		window.removeEventListener('pointerup', clearMessageOutlineScrollbarDragPrime, true);
		window.removeEventListener('pointercancel', clearMessageOutlineScrollbarDragPrime, true);
	});

	$: if ($showOverview) {
		void tick().then(() => {
			scheduleOverviewFocusedMessageSync();
		});
	} else {
		overviewPinnedMessageId = null;
		overviewNavigationInFlight = false;
		overviewFocusedMessageId.set(null);
	}

	$: if ($showOverview && history.currentId) {
		void tick().then(() => {
			scheduleOverviewFocusedMessageSync();
		});
	}

	// File upload functions

	const getUploadLocalizeOptions = () => ({
		isAdmin: $user?.role === 'admin'
	});

	const setLocalUploadFailure = (tempItemId: string, error: unknown) => {
		const localized = getLocalizedFileUploadDiagnostic(
			error,
			$i18n.t.bind($i18n),
			getUploadLocalizeOptions()
		);
		const diagnostic = getFileUploadDiagnostic(error) ?? {
			code: localized.code,
			title: localized.title,
			message: localized.message,
			hint: localized.hint,
			blocking: localized.blocking
		};

		files = files.map((item) =>
			item?.itemId === tempItemId
				? {
						...item,
						status: 'failed',
						error: localized.message,
						errorTitle: localized.title,
						errorHint: localized.hint,
						diagnostic
					}
				: item
		);

		toast.error(localizeFileUploadError(error, $i18n.t.bind($i18n), getUploadLocalizeOptions()));
	};

	const uploadGoogleDriveFile = async (fileData) => {
		console.log('Starting uploadGoogleDriveFile with:', {
			id: fileData.id,
			name: fileData.name,
			url: fileData.url,
			headers: {
				Authorization: `Bearer ${token}`
			}
		});

		// Validate input
		if (!fileData?.id || !fileData?.name || !fileData?.url || !fileData?.headers?.Authorization) {
			throw new Error('Invalid file data provided');
		}

		const tempItemId = uuidv4();
		const fileItem = {
			type: 'file',
			file: '',
			id: null,
			url: fileData.url,
			name: fileData.name,
			collection_name: '',
			status: 'uploading',
			error: '',
			errorTitle: '',
			errorHint: '',
			diagnostic: null,
			itemId: tempItemId,
			size: 0
		};

		try {
			files = [...files, fileItem];
			console.log('Processing web file with URL:', fileData.url);

			// Configure fetch options with proper headers
			const fetchOptions = {
				headers: {
					Authorization: fileData.headers.Authorization,
					Accept: '*/*'
				},
				method: 'GET'
			};

			// Attempt to fetch the file
			console.log('Fetching file content from Google Drive...');
			const fileResponse = await fetch(fileData.url, fetchOptions);

			if (!fileResponse.ok) {
				const errorText = await fileResponse.text();
				throw new Error(`Failed to fetch file (${fileResponse.status}): ${errorText}`);
			}

			// Get content type from response
			const contentType = fileResponse.headers.get('content-type') || 'application/octet-stream';
			console.log('Response received with content-type:', contentType);

			// Convert response to blob
			console.log('Converting response to blob...');
			const fileBlob = await fileResponse.blob();

			if (fileBlob.size === 0) {
				throw new Error('Retrieved file is empty');
			}

			console.log('Blob created:', {
				size: fileBlob.size,
				type: fileBlob.type || contentType
			});

			// Create File object with proper MIME type
			const file = new File([fileBlob], fileData.name, {
				type: fileBlob.type || contentType
			});

			console.log('File object created:', {
				name: file.name,
				size: file.size,
				type: file.type
			});

			if (file.size === 0) {
				throw new Error('Created file is empty');
			}

			// Upload file to server
			console.log('Uploading file to server...');
			const uploadedFile = await uploadFile(localStorage.token, file, {
				process: !showHermesOptions
			});

			if (!uploadedFile) {
				throw new Error('Server returned null response for file upload');
			}

			console.log('File uploaded successfully:', uploadedFile);

			// Update file item with upload results
			fileItem.status = 'uploaded';
			fileItem.file = uploadedFile;
			fileItem.id = uploadedFile.id;
			fileItem.size = file.size;
			fileItem.collection_name = uploadedFile?.meta?.collection_name;
			fileItem.processing_mode = uploadedFile?.meta?.processing_mode;
			if (uploadedFile?.meta?.processing_mode === 'full_context') {
				fileItem.context = 'full';
			}
			fileItem.url = `${WEBUI_API_BASE_URL}/files/${uploadedFile.id}`;

			files = files;
			toast.success($i18n.t('File uploaded successfully'));
		} catch (e) {
			console.error('Error uploading file:', e);
			setLocalUploadFailure(tempItemId, e);
		}
	};

	const uploadWeb = async (url) => {
		console.log(url);

		const fileItem = {
			type: 'doc',
			name: url,
			collection_name: '',
			status: 'uploading',
			url: url,
			error: ''
		};

		try {
			files = [...files, fileItem];
			const res = await processWeb(localStorage.token, '', url);

			if (res) {
				fileItem.status = 'uploaded';
				fileItem.collection_name = res.collection_name;
				fileItem.file = {
					...res.file,
					...fileItem.file
				};

				files = files;
			}
		} catch (e) {
			// Remove the failed doc from the files array
			files = files.filter((f) => f.name !== url);
			toast.error(JSON.stringify(e));
		}
	};

	const uploadYoutubeTranscription = async (url) => {
		console.log(url);

		const fileItem = {
			type: 'doc',
			name: url,
			collection_name: '',
			status: 'uploading',
			context: 'full',
			url: url,
			error: ''
		};

		try {
			files = [...files, fileItem];
			const res = await processYoutubeVideo(localStorage.token, url);

			if (res) {
				fileItem.status = 'uploaded';
				fileItem.collection_name = res.collection_name;
				fileItem.file = {
					...res.file,
					...fileItem.file
				};
				files = files;
			}
		} catch (e) {
			// Remove the failed doc from the files array
			files = files.filter((f) => f.name !== url);
			toast.error(formatError(e));
		}
	};

	const syncTemporaryChatState = (settingsSource = $settings) => {
		const defaultEnabled = settingsSource?.temporaryChatByDefault ?? false;
		const { allowed, enforced } = getTemporaryChatAccess($user);
		const enabled = resolveTemporaryChatEnabled({
			searchParams: $page.url.searchParams,
			defaultEnabled,
			enforced,
			allowed
		});

		persistTemporaryChatOverride(enabled, { defaultEnabled, enforced, allowed });
		temporaryChatEnabled.set(enabled);

		return { enabled, defaultEnabled, enforced, allowed };
	};

	//////////////////////////
	// Web functions
	//////////////////////////

	const initNewChat = async (options: { fresh?: boolean; folderId?: string | null } = {}) => {
		cloudDraftOpenKey = '';
		cloudDraftOpenToken = -1;
		cloudDraftOpenChatId = '';
		cloudDraftOpenUserId = '';
		initializedChatToken = -1;
		initializedChatId = '';
		void cloudDraft?.close?.({ flush: true });
		flushHistoryCommits();
		const fresh = options.fresh ?? false;
		const inheritNewChatState = !fresh && getNewChatStateInheritanceEnabled();
		// 作废所有在途的对话加载:在 /c/X 上开新对话时,浅路由不改 chatIdProp(仍为 X),
		// 旧的 loadChat(X) 若仍在 await 中,其内部 isStale() 会因 token 变化而中止写状态,
		// 避免慢加载完成后把 X 的内容覆盖到刚打开的新对话上。
		const initializationToken = ++activeChatLoadToken;
		const initialChatIdProp = chatIdProp;
		const isStale = () =>
			initializationToken !== activeChatLoadToken || initialChatIdProp !== chatIdProp;
		loading = false;
		freshChatActive = fresh;
		composerStateSyncReady = false;
		resetReasoningSelectionTracking();
		webSearchSelectionSyncReady = false;
		webSearchStateBeforeModelOff = null;

		// 地址栏参数一律从 window.location 读,不从 $page.url 读。$page.url 只在真实导航时更新;
		// initChatHandler 里那句浅路由 replaceState('/c/<id>') 不会动它(SvelteKit 2 的 replaceState
		// 只改 history 和 page.state)。于是从 /?q=…&models=… 落地建出第一个对话之后,这个组件实例
		// 里的 $page.url 一直停在落地地址上:之后每次 initNewChat 都会再读到同一个 q、同一个 models,
		// 下面那句 pathname.includes('/c/') 也永远为假,地址栏就留在旧对话的 /c/<id> 上。
		const landing = new URL(window.location.href);

		// 在此分组新建对话: the folder's project picks the model and keeps the chat.
		pendingFolder = null;
		let folderModel: string | null = null;
		if (options.folderId) {
			const folder = (await getFolderById(localStorage.token, options.folderId).catch(
				() => null
			)) as { id: string; name: string; meta?: { project?: { model?: string } } } | null;
			if (isStale()) return;
			if (folder) {
				pendingFolder = { id: folder.id, name: folder.name };
				folderModel = folder?.meta?.project?.model ?? null;
			}
		}

		if (landing.searchParams.get('models')) {
			selectedModels = landing.searchParams.get('models')?.split(',');
		} else if (landing.searchParams.get('model')) {
			const urlModels = landing.searchParams.get('model')?.split(',');

			if (urlModels.length === 1) {
				const m = getModelById(urlModels[0]);
				if (!m) {
					selectedModels = [getCanonicalModelId(urlModels[0]) || ''];
					const modelSelectorButton = document.getElementById('model-selector-0-button');
					if (modelSelectorButton) {
						modelSelectorButton.click();
						await tick();
						if (isStale()) return;

						const modelSelectorInput = document.getElementById('model-search-input');
						if (modelSelectorInput) {
							modelSelectorInput.focus();
							modelSelectorInput.value = urlModels[0];
							modelSelectorInput.dispatchEvent(new Event('input'));
						}
					}
				} else {
					selectedModels = urlModels.map((id) => getCanonicalModelId(id)).filter(Boolean);
				}
			} else {
				selectedModels = urlModels.map((id) => getCanonicalModelId(id)).filter(Boolean);
			}
		} else if (folderModel) {
			selectedModels = [folderModel];
		} else if (!fresh && $selectedAssistantScene?.id) {
			selectedModels = [$selectedAssistantScene.id];
		} else if (!fresh && inheritNewChatState) {
			const scopedKey = getSelectedModelsStorageKey();
			const legacyKey = getLegacySelectedModelsStorageKey();
			const { value, usedLegacy } = readStorageItem(sessionStorage, scopedKey, legacyKey);
			if (value) {
				const storedSelectedModels = safeParseStoredJson<string[] | null>(value, null);
				if (Array.isArray(storedSelectedModels)) {
					selectedModels = storedSelectedModels;
					if (usedLegacy) {
						migrateStorageItem(sessionStorage, scopedKey, legacyKey, value);
					}
				}
			} else {
				if ($settings?.models) {
					selectedModels = $settings?.models;
				}
			}
		} else if ($settings?.models) {
			selectedModels = $settings?.models;
		} else if (fresh || !inheritNewChatState) {
			// fresh=true but no default model configured — reset to empty so user must choose
			selectedModels = [''];
		}

		// Only validate against modelsMap when models are actually loaded.
		// On page refresh, initNewChat() may run before models load from API —
		// filtering against an empty modelsMap would discard the valid sessionStorage value.
		// The recovery block (line 573) and ModelSelector validation handle deferred validation.
		if (modelsMap.size > 0) {
			const hadExplicitSelectedModels = selectedModels.some(
				(modelId) => `${modelId ?? ''}`.trim() !== ''
			);
			const resolvedSelectedModels = resolveAvailableChatModelSelectionValues($models, selectedModels);
			selectedModels = resolvedSelectedModels.values;
			if (resolvedSelectedModels.droppedUnavailable) {
				removeSessionSelectedModels();
			}
			if (
				selectedModels.length === 0 ||
				(selectedModels.length === 1 && selectedModels[0] === '')
			) {
				if (hadExplicitSelectedModels) {
					selectedModels = [''];
				} else if (!fresh && inheritNewChatState && $models.length > 0) {
					// Non-fresh: auto-select first available model as fallback
					selectedModels = [getModelSelectionId($models[0])];
				} else {
					// Fresh with no default: keep empty so user must choose
					selectedModels = [''];
				}
			}
		}

		let temporaryChatState = syncTemporaryChatState();
		hermesOptions = { ...NEW_CHAT_HERMES_RUN_OPTIONS };
		// Only what was queued in an unsaved new chat goes; other chats keep theirs.
		messageQueue = messageQueue.filter((item) => item.chatId);

		// Store setters are synchronous. Yielding between them let a navigation
		// load its history before this older initialization resumed and erased it.
		showControls.set(false);
		showCallOverlay.set(false);
		showLiveVoice.set(false);
		showOverview.set(false);
		showArtifacts.set(false);

		if (landing.pathname.includes('/c/')) {
			// 用 SvelteKit 的 replaceState 走浅路由:它维护 history 里的路由索引,
			// 避免地址栏与路由状态不同步导致点击侧边栏首个对话不跳转。($page.url 不会跟着变,
			// 所以地址栏参数都从上面的 landing 读。)
			replaceState(
				getTemporaryChatNavigationPath({
					currentUrl: new URL(window.location.href),
					enabled: temporaryChatState.enabled,
					defaultEnabled: temporaryChatState.defaultEnabled,
					enforced: temporaryChatState.enforced,
					allowed: temporaryChatState.allowed,
					pathname: '/'
				}),
				$page.state
			);
		}

		resetAutoScrollLock();

		clearingChatIdForNewChat = true;
		try {
			chatId.set('');
		} finally {
			clearingChatIdForNewChat = false;
		}
		chatTitle.set('');

		history = {
			messages: {},
			currentId: null
		};
		setSelectionThreadsState(createEmptySelectionThreads());
		expandedSelectionThreadId.set(null);
		clearResponseAnimationControllers();
		prompt = '';
		files = [];

		if (fresh || !inheritNewChatState) {
			chat = null;
			tags = [];
			taskIds = null;
			processing = '';
			atSelectedModel = undefined;
			activeAssistant = null;
			selectedToolIds = [];
			toolSelectionTouched = false;
			selectedSkillIds = [];
			skillSelectionTouched = false;
			hasPersistedComposerState = false;
			imageGenerationEnabled = false;
			imageGenerationOptions = {};
			rememberedImageConfig = recallChatImageMemory();
			codeInterpreterEnabled = false;
		}

		chatFiles = [];
		params = {};
		hasPersistedComposerState = false;
		selectedToolIds = [];
		toolSelectionTouched = false;
		toolAutoSelectActive = true;
		selectedSkillIds = [];
		skillSelectionTouched = false;

		if (fresh || !inheritNewChatState) {
			clearNewChatStateCache();
			// 全新对话：读取全局默认思考强度/预算（管理员可配，默认 xhigh），按模型能力兜底
			applyGlobalDefaultThinking();
			webSearchMode = getPreferredDefaultWebSearchMode();
			webSearchModeSource = 'default';
		} else {
			reasoningEffort = null;
			maxThinkingTokens = null;
			webSearchMode = getPreferredDefaultWebSearchMode();
			webSearchModeSource = 'default';
			restoreChatSessionState('');
			// restoreChatSessionState clears per-message dispatch via applyComposerState; apply new-chat default dispatch.
			hermesOptions = { ...hermesOptions, dispatch: NEW_CHAT_HERMES_RUN_OPTIONS.dispatch };
			if (reasoningEffort) {
				params.reasoning_effort = reasoningEffort;
			}
			if (maxThinkingTokens != null) {
				params.max_thinking_tokens = maxThinkingTokens;
			}
		}

		if (landing.searchParams.get('youtube')) {
			uploadYoutubeTranscription(
				`https://www.youtube.com/watch?v=${landing.searchParams.get('youtube')}`
			);
		}
		if (landing.searchParams.get('web-search') === 'true') {
			webSearchMode = 'halo';
			webSearchModeSource = 'user';
		}

		if (landing.searchParams.get('image-generation') === 'true') {
			imageGenerationEnabled = true;
		}

		// 地址栏不能替人勾工具和技能(?tools= / ?tool-ids= / ?skills= / ?skill-ids= 一律不认):
		// 一个链接就能给对话挂上能执行命令的工具,而用户只看见一句问题。模型(?models=)还照旧带,
		// 因为它就显示在输入框上方,发之前看得见。

		if (landing.searchParams.get('call') === 'true') {
			showCallOverlay.set(true);
			showControls.set(true);
		}

		// ?q= 只把问题填进输入框,由人自己点发送,不再「落地就自动发」:谁都能做一个带 ?q= 和
		// ?models= 的链接,点开就以这个账号、用链接指定的模型(包括能执行命令的 hermes-agent)发出
		// 别人写的指令。书签中心「发送到 AI 聊天」照样把问题和模型带过来,多按一下发送。
		// 问题只取一次:取到的同时把 q 从地址栏摘掉。这里必须现读 window.location、不能用上面的
		// 快照,更不能用 $page.url(见上):从书签中心带问题落地、建出对话之后,再点一次「新对话」
		// 不能又把同一个问题填回来。
		const landingPrompt = takeLandingPrompt(window.location.href);
		if (landingPrompt) {
			replaceState(landingPrompt.path, $page.state);
			prompt = landingPrompt.prompt;
		}

		// Only validate model IDs when models are actually loaded
		if (modelsMap.size > 0) {
			const resolvedSelectedModels = resolveAvailableChatModelSelectionValues($models, selectedModels);
			selectedModels =
				resolvedSelectedModels.values.length > 0 ? resolvedSelectedModels.values : [''];
			if (resolvedSelectedModels.droppedUnavailable) {
				removeSessionSelectedModels();
			}
		}

		const userSettings = await getUserSettings(localStorage.token);
		// A new load, another new-chat request or unmount owns the state now.
		if (isStale()) return;

		if (userSettings) {
			applyUserSettingsSnapshot(userSettings, get(settings) ?? {});
			temporaryChatState = syncTemporaryChatState(userSettings.ui);
		} else {
			const fallbackSettings = get(settings) ?? {};
			settings.set(fallbackSettings);
			temporaryChatState = syncTemporaryChatState(fallbackSettings);
		}

		if (fresh && landing.searchParams.get('web-search') !== 'true') {
			webSearchMode = getPreferredDefaultWebSearchMode();
			webSearchModeSource = 'default';
		}

		if (fresh) {
			const pendingAssistant = toChatAssistantSnapshot(
				safeParseStoredJson<Record<string, unknown> | null>(
					sessionStorage.getItem(PENDING_ASSISTANT_STORAGE_KEY),
					null
				)
			);
			sessionStorage.removeItem(PENDING_ASSISTANT_STORAGE_KEY);

			if (pendingAssistant) {
				selectedAssistantScene.set(null);
				activateAssistant(pendingAssistant);
			}
		}

		// "发到对话" in the image studio (see image-handoff.ts): read once. The chat
		// switches to the studio's image model, so the image chip and its options
		// come and go with the model like any other pick of an image model.
		const imageHandoff = takeChatImageHandoff(
			typeof sessionStorage === 'undefined' ? null : sessionStorage
		);
		if (imageHandoff) {
			const imageModel = pickChatImageModel($models, imageHandoff.model);
			if (imageModel) {
				selectedModels = [getModelRequestId(imageModel)];
			}
			await attachImageForEditing(imageHandoff.fileId, imageHandoff.name);
			if (isStale()) return;
		}

		// 「带去新对话」 from 讨论台 / 协作台: the draft is filled in (not sent), files attached.
		// No itemId on them: they belong to the discussion or team, so taking one out
		// of the message box must not delete it (see chatImageFileFromHandoff).
		// A handoff that names the model and asks for the text to go out at once (`send`), like
		// ?q= above, waits for the model list the same way.
		const chatHandoffEntry = takeHandoff(
			typeof sessionStorage === 'undefined' ? null : sessionStorage,
			'chat', { ownerId: $user?.id ?? '' }
		);
		if (chatHandoffEntry) {
			const handedModel = chatHandoffEntry.models[0] ?? '';
			if (handedModel) {
				if ($models.length === 0) {
					await ensureModels(localStorage.token, { reason: 'chat-handoff' }).catch(() => {});
					if (isStale()) return;
				}
				const handed = resolveAvailableChatModelSelectionValues($models, [handedModel]);
				if (handed.values[0]) selectedModels = [handed.values[0]];
				await tick();
				if (isStale()) return;
			}
			if (chatHandoffEntry.text && !chatHandoffEntry.send) void applyHandedDraft(chatHandoffEntry.text);
			if (chatHandoffEntry.files.length) {
				files = [
					...files,
					...chatHandoffEntry.files.map((f) =>
						f.type === 'image'
							? {
									type: 'image',
									id: f.id,
									url: `${WEBUI_API_BASE_URL}/files/${f.id}/content`,
									name: f.name,
									status: 'uploaded'
								}
							: {
									type: 'file',
									id: f.id,
									url: `${WEBUI_API_BASE_URL}/files/${f.id}`,
									name: f.name,
									status: 'uploaded'
								}
					)
				];
			}
			if (chatHandoffEntry.send && chatHandoffEntry.text) {
				prompt = chatHandoffEntry.text;
				await tick();
				if (isStale()) return;
				submitPrompt(prompt);
			}
		}

		if (window.location.pathname === '/') {
			// 浅路由同步,理由同上,避免与 SvelteKit 路由状态脱节
			replaceState(
				getTemporaryChatNavigationPath({
					currentUrl: new URL(window.location.href),
					enabled: temporaryChatState.enabled,
					defaultEnabled: temporaryChatState.defaultEnabled,
					enforced: temporaryChatState.enforced,
					allowed: temporaryChatState.allowed,
					pathname: '/'
				}),
				$page.state
			);
		}

		if (pendingFolder && !$temporaryChatEnabled) {
			const projectId=pendingFolder.id;
			try{
				const rules=(await saved('project')).find(r=>r.id===projectId);
				if(isStale())return;
				if(rules && !prompt && !files.length && !$temporaryChatEnabled) {
					hermesOptions=normalizeHermesRunOptions({dispatch:rules.dispatch});
					prompt=[rules.directory?'工作目录：'+rules.directory:'',rules.text?'项目参考：'+rules.text:'',
						rules.delivery?'交付要求：'+rules.delivery:''].filter(Boolean).join('\n');
				}
			}catch{if(!isStale())toast.warning('项目附加设置未能读取，请核对后发送')}
			if(isStale())return;
		}
		const chatInput = document.getElementById('chat-input');
		setTimeout(() => chatInput?.focus(), 0);
		initializedChatToken = initializationToken;
		initializedChatId = '';
		composerStateSyncReady = true;
		webSearchSelectionSyncReady = true;
		initializeReasoningSelectionTracking();
		syncImageGenerationForDedicatedModel({ force: true });

		if (fresh && landing.searchParams.get('fresh-chat') === 'true') {
			const url = new URL(window.location.href);
			url.searchParams.delete('fresh-chat');
			// 浅路由同步,理由同上
			replaceState(`${url.pathname}${url.search}${url.hash}`, $page.state);
		}
	};

	// The request is seen inside this component's reactive update. initNewChat clears
	// history before its first await, so started right there it ran after `$: hasMessages`
	// had already been worked out for that update: a new chat opened from a chat kept the
	// old chat's hasMessages and showed the plain chat greeting instead of the home page.
	const startRequestedNewChat = async (fresh: boolean, folderId: string | null = null) => {
		const loadToken = activeChatLoadToken;
		await tick();
		// A chat opened in the meantime wins over the new chat.
		if (loadToken !== activeChatLoadToken) return;
		await initNewChat({ fresh, folderId });
	};

	$: if ($newChatRequest && $newChatRequest.id !== lastHandledNewChatRequestId) {
		const request = $newChatRequest;
		lastHandledNewChatRequestId = request.id;
		newChatRequest.set(null);
		void startRequestedNewChat(request.fresh ?? false, request.folderId ?? null);
	}

	const initializeFreshChat = async (requestKey: string) => {
		const loadToken = activeChatLoadToken;
		await tick();
		if (
			loadToken !== activeChatLoadToken || chatIdProp || $page.url.toString() !== requestKey
		) {
			return;
		}
		await initNewChat({ fresh: true });
	};

	$: {
		const freshChatRequested =
			!chatIdProp &&
			$page.url.pathname === '/' &&
			$page.url.searchParams.get('fresh-chat') === 'true';
		const requestKey = freshChatRequested ? $page.url.toString() : '';

		if (freshChatRequested && requestKey !== lastFreshChatRequest) {
			lastFreshChatRequest = requestKey;
			void initializeFreshChat(requestKey);
		} else if (!freshChatRequested) {
			lastFreshChatRequest = '';
		}
	}

	const loadChat = async (targetChatId: string = chatIdProp, loadToken: number = activeChatLoadToken) => {
		flushHistoryCommits();
		const navigationId = targetChatId;
		// stale 判定:loadToken 失效说明本次加载已被更新的请求或"新对话"(initNewChat 会作废 token)取代。
		// 不能仅靠 navigationId !== chatIdProp —— 在 /c/X 浅路由开新对话时 chatIdProp 仍为 X,该判定会漏判,
		// 导致旧的慢加载把 X 的状态写回新对话界面(竞态)。token 是统一、可靠的失效信号。
		const isStale = () => loadToken !== activeChatLoadToken || navigationId !== chatIdProp;
		// 任何状态写入前先判一次:本次加载若已被新请求/新对话取代,直接退出,不污染组件状态。
		if (isStale()) return null;
		chatId.set(targetChatId);
		tags = [];
		taskIds = null;
		const chatContextPromise = getChatContextById(localStorage.token, targetChatId).catch(() => ({
			tags: [],
			task_ids: []
		}));

		// 用局部变量接收,确认 token 仍有效后再写入组件级 chat 变量,
		// 避免慢加载返回时把旧对话的 chat 对象写回(影响分享/菜单/initChatHandler 等)。
		let loadedChat = await getChatById(localStorage.token, targetChatId).catch(() => null);

		if (isStale()) return null;

		// /c/<hermes session id> (the link under a Telegram / QQ runner report): import that
		// conversation when it is not here yet; refresh it in the background when it is.
		if (isHermesSessionId(targetChatId)) {
			const resolved = await resolveHermesSessionChat(localStorage.token, targetChatId, loadedChat);
			if (isStale()) return null;
			loadedChat = resolved.chat;
			if (resolved.imported) {
				void getChatList(localStorage.token, $currentChatPage)
					.then((list) => chats.set(list))
					.catch(() => {});
			}
		}

		// A 讨论台 discussion is a chat too (title, folders, search); it is read in its room.
		if (loadedChat?.chat?.discussionRoom) {
			await goto(`/discuss/${targetChatId}`, { replaceState: true });
			return null;
		}
		// A 精答 is an ordinary chat once answered; while its first answer is still being made it
		// is followed on the answer desk.
		const answerDesk = loadedChat?.chat?.answerDesk;
		if (answerDesk?.messageId && loadedChat?.chat?.history?.messages?.[answerDesk.messageId]?.done === false) {
			await goto(`/answer/${targetChatId}`, { replaceState: true });
			return null;
		}

		chat = loadedChat;
		persistedChatSnapshot = loadedChat?.chat ? structuredClone(loadedChat.chat) : null;

		if (chat) {
			const chatContent = chat.chat;

			if (chatContent) {
				if ($models.length === 0) {
					await ensureModels(localStorage.token, { reason: 'chat-history-model-recovery' }).catch(() => {});
					await tick();
					// ensureModels 是异步 await,期间可能已开新对话/切换,需在写状态前再次校验。
					if (isStale()) return null;
				}

				const loadedModels =
					(chatContent?.models ?? undefined) !== undefined ? chatContent.models : chatContent.model;
				history =
					(chatContent?.history ?? undefined) !== undefined
						? chatContent.history
						: convertMessagesToHistory(chatContent.messages);
				selectedModels =
					modelsMap.size > 0
						? recoverLoadedChatModelState(chatContent, history, loadedModels)
						: Array.isArray(loadedModels)
							? loadedModels
							: [loadedModels ?? ''];

				chatTitle.set(chatContent.title);

				params = chatContent?.params ?? {};
				activeAssistant = toChatAssistantSnapshot(chatContent?.assistant ?? null);
				chatFiles = chatContent?.files ?? [];
				hasPersistedComposerState = false;
				toolAutoSelectActive = false;
				hermesOptions = { ...EMPTY_HERMES_RUN_OPTIONS };
				applyComposerState(chatContent?.composer_state, { markPersisted: true });
				composerStatePersister.markPersisted(targetChatId, buildComposerStatePayload());
				setRuntimeSelectionThreadsState(normalizeSelectionThreads(chatContent?.selectionThreads));
				expandedSelectionThreadId.set(null);

				if (chat.assistant_id) {
					if ($models.length === 0) {
						await ensureModels(localStorage.token, { reason: 'chat-assistant-scene' }).catch(() => {});
						await tick();
						if (isStale()) return null;
					}

					const assistantScene =
						getModelById(chat.assistant_id) ??
						(await getWorkspaceModelById(localStorage.token, chat.assistant_id).catch(() => null));

					if (isStale()) return null;

					selectedAssistantScene.set(assistantScene ?? null);
				} else {
					selectedAssistantScene.set(null);
				}

				void (async () => {
					const nextContext = await chatContextPromise;

					if (isStale()) return;

					tags = nextContext?.tags ?? [];
					taskIds = nextContext?.task_ids ?? [];
					reconcileLoadedAssistantMessages(taskIds);
					// A reply that finished while another chat was open leaves the
					// message queued here unsent: send it now that the chat is back.
					await tick();
					if (!isStale()) await drainQueuedMessage(targetChatId);
				})();

				resetAutoScrollLock();
				return true;
			} else {
				return null;
			}
		}
	};

	const reconcileLoadedAssistantMessages = (activeTaskIds: string[] | null) => {
		const hasPendingTask = Array.isArray(activeTaskIds) && activeTaskIds.length > 0;
		const pendingAssistantIds = new Set<string>();

		if (hasPendingTask) {
			for (const [messageId, message] of Object.entries(history.messages)) {
				if (message?.role === 'assistant' && message.done === false && !isResponseStopped(message)) {
					pendingAssistantIds.add(messageId);
				}
			}

			const currentMessage = history.currentId ? history.messages[history.currentId] : null;
			const currentMessageStopped = isResponseStopped(currentMessage);
			if (currentMessage?.role === 'assistant' && !currentMessageStopped) {
				pendingAssistantIds.add(currentMessage.id);

				const parentMessage = currentMessage.parentId
					? history.messages[currentMessage.parentId]
					: null;
				for (const siblingId of parentMessage?.childrenIds ?? []) {
					const sibling = history.messages[siblingId];
					if (sibling?.role === 'assistant' && sibling.done !== true && !isResponseStopped(sibling)) {
						pendingAssistantIds.add(siblingId);
					}
				}
			}

			if (pendingAssistantIds.size === 0 && !currentMessageStopped) {
				const latestAssistantEntry = Object.entries(history.messages)
					.filter(([, message]) => message?.role === 'assistant' && !isResponseStopped(message))
					.sort(([, a], [, b]) => (a?.timestamp ?? 0) - (b?.timestamp ?? 0))
					.at(-1);

				if (latestAssistantEntry) {
					pendingAssistantIds.add(latestAssistantEntry[0]);
				}
			}
		}
		const hasActivePendingResponse = hasPendingTask && pendingAssistantIds.size > 0;

		for (const [messageId, message] of Object.entries(history.messages)) {
			if (message?.role !== 'assistant') {
				continue;
			}

			if (hasActivePendingResponse && pendingAssistantIds.has(messageId)) {
				message.done = false;
			} else if (!hasActivePendingResponse && isUnresolvedEmptyAssistantMessage(message)) {
				markUnresolvedEmptyAssistantMessage(message);
			} else {
				message.done = true;
			}
		}

		if (!hasActivePendingResponse) {
			taskIds = null;
		}

		activeChatIds.update((ids) => {
			const next = new Set(ids);
			if (hasActivePendingResponse && $chatId) {
				next.add($chatId);
			} else {
				next.delete($chatId);
			}
			return next;
		});
		notifyHistoryUpdated();
	};

	const isNearBottom = () => {
		if (!messagesContainerElement) {
			return true;
		}

		return (
			messagesContainerElement.scrollHeight -
				messagesContainerElement.scrollTop -
				messagesContainerElement.clientHeight <
			20
		);
	};

	const isStreamingResponseActive = () => {
		if (Array.isArray(taskIds) && taskIds.length > 0) {
			return true;
		}

		if (!history.currentId) {
			return false;
		}

		const currentMessage = history.messages?.[history.currentId];
		if (!currentMessage) {
			return false;
		}

		if (currentMessage.role === 'assistant') {
			return currentMessage.done !== true;
		}

		return (currentMessage.childrenIds ?? []).some((messageId) => {
			const childMessage = history.messages?.[messageId];
			return childMessage?.role === 'assistant' && childMessage?.done !== true;
		});
	};

	const shouldAutoScrollOnStreaming = () => {
		return ($settings?.enableAutoScrollOnStreaming ?? true) && !userHasScrolled;
	};

	type ResponseAnimationController = {
		destroy: () => void;
		enqueue: (text: string) => void;
		flush: () => Promise<void>;
	};

	const responseAnimationControllers = new Map<string, ResponseAnimationController>();

	const emitLatestMessageSentence = (message) => {
		if (!($showCallOverlay || $settings?.responseAutoPlayback)) {
			return;
		}

		const messageContentParts = getMessageContentParts(
			message.content,
			$config?.audio?.tts?.split_on ?? 'punctuation'
		);
		messageContentParts.pop();

		if (
			messageContentParts.length > 0 &&
			messageContentParts[messageContentParts.length - 1] !== message.lastSentence
		) {
			message.lastSentence = messageContentParts[messageContentParts.length - 1];
			eventTarget.dispatchEvent(
				new CustomEvent('chat', {
					detail: {
						id: message.id,
						content: messageContentParts[messageContentParts.length - 1]
					}
				})
			);
		}
	};

	const appendAnimatedMessageContent = (message, text: string) => {
		if (!text || (message.content == '' && text == '\n')) {
			return;
		}

		message.content += text;

		if (navigator.vibrate && ($settings?.hapticFeedback ?? false)) {
			navigator.vibrate(5);
		}

		emitLatestMessageSentence(message);
		// shown with the caller's commit (collected per frame while streaming, scrolled there)
	};

	const createResponseAnimationController = (message): ResponseAnimationController => ({
		destroy() {},
		enqueue(text: string) {
			appendAnimatedMessageContent(message, text);
		},
		async flush() {}
	});

	const getResponseAnimationController = (message) => {
		let controller = responseAnimationControllers.get(message.id);
		if (controller) {
			return controller;
		}

		controller = createResponseAnimationController(message);
		responseAnimationControllers.set(message.id, controller);
		return controller;
	};

	const releaseResponseAnimationController = async (
		messageId: string,
		{ flush = true }: { flush?: boolean } = {}
	) => {
		const controller = responseAnimationControllers.get(messageId);
		if (!controller) {
			return;
		}

		if (flush) {
			await controller.flush();
		}

		controller.destroy();
		responseAnimationControllers.delete(messageId);
	};

	const clearResponseAnimationControllers = () => {
		for (const controller of responseAnimationControllers.values()) {
			controller.destroy();
		}
		responseAnimationControllers.clear();
	};

	const resetAutoScrollLock = () => {
		userHasScrolled = false;
		autoScroll = true;
	};

	const resolveOverviewFocusedMessageId = () => {
		if (
			overviewPinnedMessageId &&
			history.messages?.[overviewPinnedMessageId] &&
			(overviewNavigationInFlight || !messagesContainerElement)
		) {
			return overviewPinnedMessageId;
		}

		if (!messagesContainerElement) {
			return history.currentId ?? null;
		}

		const containerRect = messagesContainerElement.getBoundingClientRect();
		const visibleMessages = Array.from(
			messagesContainerElement.querySelectorAll<HTMLElement>('[id^="message-"]')
		)
			.map((element) => {
				const messageId = element.id.replace(/^message-/, '');
				return {
					messageId,
					rect: element.getBoundingClientRect()
				};
			})
			.filter(
				({ messageId, rect }) =>
					Boolean(history.messages?.[messageId]) &&
					rect.bottom >= containerRect.top + 8 &&
					rect.top <= containerRect.bottom - 8
			);

		if (visibleMessages.length === 0) {
			if (overviewPinnedMessageId && history.messages?.[overviewPinnedMessageId]) {
				return overviewPinnedMessageId;
			}
			return history.currentId ?? null;
		}

		if (
			overviewPinnedMessageId &&
			visibleMessages.some(({ messageId }) => messageId === overviewPinnedMessageId)
		) {
			return overviewPinnedMessageId;
		}

		const anchorPadding = Math.min(72, containerRect.height / 2);
		const anchorY =
			containerRect.top +
			Math.min(
				Math.max(containerRect.height * 0.32, anchorPadding),
				containerRect.height - anchorPadding
			);

		const containingMessage = visibleMessages.find(
			({ rect }) => rect.top <= anchorY && rect.bottom >= anchorY
		);

		if (containingMessage) {
			return containingMessage.messageId;
		}

		return visibleMessages.reduce((closest, current) => {
			const currentDistance = Math.abs((current.rect.top + current.rect.bottom) / 2 - anchorY);
			const closestDistance = Math.abs((closest.rect.top + closest.rect.bottom) / 2 - anchorY);
			return currentDistance < closestDistance ? current : closest;
		}).messageId;
	};

	const syncOverviewFocusedMessage = () => {
		if (!$showOverview) {
			return;
		}

		overviewFocusedMessageId.set(resolveOverviewFocusedMessageId());
	};

	const scheduleOverviewFocusedMessageSync = () => {
		if (!$showOverview || _overviewFocusRafId !== null) {
			return;
		}

		_overviewFocusRafId = requestAnimationFrame(() => {
			_overviewFocusRafId = null;
			syncOverviewFocusedMessage();
		});
	};

	const cancelScheduledScrollToBottom = () => {
		if (_scrollRafId !== null) {
			cancelAnimationFrame(_scrollRafId);
			_scrollRafId = null;
		}
		if (_scrollResetRafId !== null) {
			cancelAnimationFrame(_scrollResetRafId);
			_scrollResetRafId = null;
		}
		if (_overviewFocusRafId !== null) {
			cancelAnimationFrame(_overviewFocusRafId);
			_overviewFocusRafId = null;
		}
		if (_overviewNavigationTimer !== null) {
			clearTimeout(_overviewNavigationTimer);
			_overviewNavigationTimer = null;
		}
	};

	const handleMessagesScroll = () => {
		if (!messagesContainerElement || isAutoScrolling) {
			return;
		}

		if (overviewNavigationInFlight) {
			autoScroll = isNearBottom();
			if (autoScroll) {
				userHasScrolled = false;
			}
			armOverviewNavigationEnd(120);
			return;
		}

		if (shouldRevealMessageOutlineFromScroll()) {
			revealMessageOutline();
		}

		if (overviewPinnedMessageId) {
			overviewPinnedMessageId = null;
		}

		if (isNearBottom()) {
			userHasScrolled = false;
			autoScroll = true;
			scheduleOverviewFocusedMessageSync();
			return;
		}

		userHasScrolled = true;
		autoScroll = false;
		scheduleOverviewFocusedMessageSync();
	};

	let _scrollRafId: number | null = null;
	const cancelPendingAutoScrollFrames = () => {
		if (_scrollRafId !== null) {
			cancelAnimationFrame(_scrollRafId);
			_scrollRafId = null;
		}

		if (_scrollResetRafId !== null) {
			cancelAnimationFrame(_scrollResetRafId);
			_scrollResetRafId = null;
		}

		isAutoScrolling = false;
	};

	const scrollToBottomImmediately = () => {
		if (!messagesContainerElement) {
			return;
		}

		cancelPendingAutoScrollFrames();
		resetAutoScrollLock();
		userHasScrolled = false;
		autoScroll = true;
		messagesContainerElement.scrollTop = messagesContainerElement.scrollHeight;
		scheduleOverviewFocusedMessageSync();
	};

	const scrollToBottom = async (behavior: ScrollBehavior = 'auto') => {
		if (_scrollRafId !== null) return;
		resetAutoScrollLock();
		_scrollRafId = requestAnimationFrame(() => {
			_scrollRafId = null;
			if (messagesContainerElement) {
				isAutoScrolling = true;
				messagesContainerElement.scrollTo({
					top: messagesContainerElement.scrollHeight,
					behavior
				});
				_scrollResetRafId = requestAnimationFrame(() => {
					_scrollResetRafId = null;
					isAutoScrolling = false;
					autoScroll = isNearBottom();
					scheduleOverviewFocusedMessageSync();
				});
			}
		});
	};
	const chatCompletedHandler = async (chatId, modelId, responseMessageId, messages) => {
		const loadToken = activeChatLoadToken;
		const isCurrent = () => $chatId === chatId && activeChatLoadToken === loadToken;
		const responseMessage = history.messages[responseMessageId];
		const responseModelIndex = getMessageModelIndex(responseMessage);
		const responseModelResolution = resolveMessageModelForAction(responseMessage, responseModelIndex);
		if (
			isBlockingModelResolution(responseModelResolution) ||
			responseModelResolution.status !== 'resolved'
		) {
			await promptModelResolution(responseModelResolution, responseModelIndex);
			history.messages[responseMessageId].error = {
				type: 'model_resolution_error',
				content: responseModelResolution.status === 'ambiguous'
					? $i18n.t('Model connection is ambiguous. Please select the model again.')
					: $i18n.t('Model connection is unavailable. Please select the model again.')
			};
			await saveChatHandler(chatId, history);
			return;
		}
		applyResolvedMessageModel(history.messages[responseMessageId], responseModelResolution);
		modelId = responseModelResolution.value;
		const res = await chatCompleted(localStorage.token, {
			model: modelId,
			messages: messages.map((m) => ({
				id: m.id,
				role: m.role,
				content: m.content,
				info: m.info ? m.info : undefined,
				timestamp: m.timestamp,
				...(m.usage ? { usage: m.usage } : {}),
				...(m.sources ? { sources: m.sources } : {})
			})),
			model_item: getModelById(modelId),
			chat_id: chatId,
			session_id: $socket?.id,
			id: responseMessageId
		}).catch(async (error) => {
			const resolutionDetail = getModelResolutionDetail(error);
			if (resolutionDetail) {
				await promptModelReselection({
					index: responseModelIndex,
					rawModelId: resolutionDetail.requestedModelId || `${modelId ?? ''}`.trim(),
					ambiguous: resolutionDetail.code === MODEL_CONNECTION_AMBIGUOUS_CODE
				});
				messages.at(-1).error = {
					type: 'model_resolution_error',
					content: resolutionDetail.message || formatError(error),
					detail: resolutionDetail
				};
				return null;
			}

			toast.error(formatError(error));
			messages.at(-1).error = { content: formatError(error) };

			return null;
		});

		if (!isCurrent()) return;
		if (res !== null && res.messages) {
			// Update chat history with the new messages
			let hasHistoryMessageUpdates = false;
			for (const message of res.messages) {
				if (message?.id) {
					// Add null check for message and message.id
					history.messages[message.id] = {
						...history.messages[message.id],
						...(history.messages[message.id].content !== message.content
							? { originalContent: history.messages[message.id].content }
							: {}),
						...message
					};
					hasHistoryMessageUpdates = true;
				}
			}

			if (hasHistoryMessageUpdates) {
				notifyHistoryUpdated();
			}
		}

		await tick();

		if ($chatId == chatId) {
			if (!$temporaryChatEnabled) {
				await saveChatHandler(chatId, history, {
					messages
				});
			}
		}

		taskIds = null;
		await tick();

		const parentId = history.messages[responseMessageId]?.parentId;
		const hasPendingSibling =
			parentId &&
			(history.messages[parentId]?.childrenIds ?? []).some(
				(id) => history.messages[id] && history.messages[id].done !== true
			);

		if (!hasPendingSibling) {
			await drainQueuedMessage(chatId);
		}
	};

	const chatActionHandler = async (chatId, actionId, modelId, responseMessageId, event = null) => {
		const messages = createMessagesList(history, responseMessageId);
		const responseMessage = history.messages[responseMessageId];
		const responseModelIndex = getMessageModelIndex(responseMessage);
		const responseModelResolution = resolveMessageModelForAction(responseMessage, responseModelIndex);
		if (
			isBlockingModelResolution(responseModelResolution) ||
			responseModelResolution.status !== 'resolved'
		) {
			await promptModelResolution(responseModelResolution, responseModelIndex);
			history.messages[responseMessageId].error = {
				type: 'model_resolution_error',
				content: responseModelResolution.status === 'ambiguous'
					? $i18n.t('Model connection is ambiguous. Please select the model again.')
					: $i18n.t('Model connection is unavailable. Please select the model again.')
			};
			await saveChatHandler(chatId, history);
			return;
		}
		applyResolvedMessageModel(history.messages[responseMessageId], responseModelResolution);
		modelId = responseModelResolution.value;

		const res = await chatAction(localStorage.token, actionId, {
			model: modelId,
			messages: messages.map((m) => ({
				id: m.id,
				role: m.role,
				content: m.content,
				info: m.info ? m.info : undefined,
				timestamp: m.timestamp,
				...(m.sources ? { sources: m.sources } : {})
			})),
			...(event ? { event: event } : {}),
			model_item: getModelById(modelId),
			chat_id: chatId,
			session_id: $socket?.id,
			id: responseMessageId
		}).catch(async (error) => {
			const resolutionDetail = getModelResolutionDetail(error);
			if (resolutionDetail) {
				await promptModelReselection({
					index: responseModelIndex,
					rawModelId: resolutionDetail.requestedModelId || `${modelId ?? ''}`.trim(),
					ambiguous: resolutionDetail.code === MODEL_CONNECTION_AMBIGUOUS_CODE
				});
				messages.at(-1).error = {
					type: 'model_resolution_error',
					content: resolutionDetail.message || formatError(error),
					detail: resolutionDetail
				};
				return null;
			}

			toast.error(formatError(error));
			messages.at(-1).error = { content: formatError(error) };
			return null;
		});

		if (res !== null && res.messages) {
			// Update chat history with the new messages
			for (const message of res.messages) {
				history.messages[message.id] = {
					...history.messages[message.id],
					...(history.messages[message.id].content !== message.content
						? { originalContent: history.messages[message.id].content }
						: {}),
					...message
				};
			}
		}

		if ($chatId == chatId) {
			if (!$temporaryChatEnabled) {
				await saveChatHandler(chatId, history, {
					messages
				});
			}
		}
	};

	const getChatEventEmitter = async (modelId: string, chatId: string = '') => {
		return setInterval(() => {
			$socket?.emit('usage', {
				action: 'chat',
				model: modelId,
				chat_id: chatId
			});
		}, 1000);
	};

	const resolveBranchPointMessageId = (sourceMessageId: string): string | null => {
		const sourceMessage = history.messages?.[sourceMessageId];
		if (!sourceMessage) {
			return null;
		}

		if (sourceMessage.role === 'assistant') {
			return sourceMessageId;
		}

		const currentPath = createMessagesList(history, history.currentId);
		const sourceIndex = currentPath.findIndex((message) => message.id === sourceMessageId);
		const nextMessage = sourceIndex >= 0 ? currentPath[sourceIndex + 1] : null;

		if (
			nextMessage?.role === 'assistant' &&
			nextMessage?.parentId === sourceMessageId &&
			nextMessage?.done === true
		) {
			return nextMessage.id;
		}

		return sourceMessageId;
	};

	const branchMessageToCurrentChat = async (sourceMessageId: string) => {
		if (
			!sourceMessageId ||
			branchingMessageId !== null ||
			!$chatId ||
			$chatId === 'local' ||
			$temporaryChatEnabled
		) {
			return;
		}

		const branchPointMessageId = resolveBranchPointMessageId(sourceMessageId);
		if (!branchPointMessageId) {
			toast.error($i18n.t('Failed to create branch'));
			return;
		}

		branchingMessageId = sourceMessageId;

		try {
			const branchedChat = await branchChatById(
				localStorage.token,
				$chatId,
				branchPointMessageId
			);

			if (!branchedChat?.id) {
				throw new Error($i18n.t('Failed to create branch'));
			}

			const targetUrl = `/c/${branchedChat.id}`;
			chatTitle.set(branchedChat.title);
			chatId.set(branchedChat.id);
			chatListRefreshTarget.set({
				id: branchedChat.id,
				title: branchedChat.title,
				updated_at: branchedChat.updated_at,
				created_at: branchedChat.created_at,
				assistant_id: branchedChat.assistant_id ?? null,
				folder_id: branchedChat.folder_id ?? null
			});
			chatListRefreshRevision.update((value) => value + 1);
			await goto(targetUrl);
			toast.success($i18n.t('Switched to new branch'));
		} catch (error) {
			toast.error(
				typeof error === 'string' && error
					? error
					: error instanceof Error && error.message
						? error.message
						: $i18n.t('Failed to create branch')
			);
		} finally {
			branchingMessageId = null;
		}
	};

	const createMessagePair = async (userPrompt) => {
		prompt = '';
		if (selectedModels.length === 0) {
			toast.error(
				hasNoModels($models, $modelsStatus)
					? noModelsMessage($user)
					: $i18n.t('Model not selected')
			);
		} else {
			const modelId = selectedModels[0];
			const model = getModelById(modelId);

			const messages = createMessagesList(history, history.currentId);
			const parentMessage = messages.length !== 0 ? messages.at(-1) : null;

			const userMessageId = uuidv4();
			const responseMessageId = uuidv4();

			const userMessage = {
				id: userMessageId,
				parentId: parentMessage ? parentMessage.id : null,
				childrenIds: [responseMessageId],
				role: 'user',
				content: userPrompt ? userPrompt : `[PROMPT] ${userMessageId}`,
				timestamp: Math.floor(Date.now() / 1000)
			};

			const responseMessage = {
				id: responseMessageId,
				parentId: userMessageId,
				childrenIds: [],
				role: 'assistant',
				content: `[RESPONSE] ${responseMessageId}`,
				done: true,
				model: modelId,
				modelName: getModelChatDisplayName(model) || model?.id || modelId,
				...(getModelRef(model) ? { model_ref: getModelRef(model) } : {}),
				modelIdx: 0,
				timestamp: Math.floor(Date.now() / 1000)
			};

			if (parentMessage) {
				parentMessage.childrenIds.push(userMessageId);
				history.messages[parentMessage.id] = parentMessage;
			}
			history.messages[userMessageId] = userMessage;
			history.messages[responseMessageId] = responseMessage;

			history.currentId = responseMessageId;

			await tick();

			if (autoScroll) {
				scrollToBottom();
			}

			if (messages.length === 0) {
				await initChatHandler(history);
			} else {
				await saveChatHandler($chatId, history);
			}
		}
	};

	const addMessages = async ({ modelId, parentId, messages }) => {
		const model = getModelById(modelId);
		// 新对话还没建：第一次写入要先建对话（实时语音可能从空白新对话开始）。
		const startsChat = !$chatId && createMessagesList(history, history.currentId).length === 0;

		let parentMessage = history.messages[parentId];
		let currentParentId = parentMessage ? parentMessage.id : null;
		for (const message of messages) {
			let messageId = uuidv4();

			if (message.role === 'user') {
				const userMessage = {
					id: messageId,
					parentId: currentParentId,
					childrenIds: [],
					timestamp: Math.floor(Date.now() / 1000),
					...message
				};

				if (parentMessage) {
					parentMessage.childrenIds.push(messageId);
					history.messages[parentMessage.id] = parentMessage;
				}

				history.messages[messageId] = userMessage;
				parentMessage = userMessage;
				currentParentId = messageId;
			} else {
				const responseMessage = {
					id: messageId,
					parentId: currentParentId,
					childrenIds: [],
					done: true,
					model: model ? getModelRequestId(model) : modelId,
					modelName: getModelChatDisplayName(model) || model?.id || modelId,
					...(getModelRef(model) ? { model_ref: getModelRef(model) } : {}),
					modelIdx: 0,
					timestamp: Math.floor(Date.now() / 1000),
					...message
				};

				if (parentMessage) {
					parentMessage.childrenIds.push(messageId);
					history.messages[parentMessage.id] = parentMessage;
				}

				history.messages[messageId] = responseMessage;
				parentMessage = responseMessage;
				currentParentId = messageId;
			}
		}

		history.currentId = currentParentId;
		await tick();

		if (autoScroll) {
			scrollToBottom();
		}

		if (startsChat) {
			await initChatHandler(history);
		} else {
			await saveChatHandler($chatId, history);
		}
	};

	// 实时语音（Gemini Live）：通话前的文字给模型当上下文，每说完一轮写进当前对话。
	const liveVoiceContext = () =>
		(createMessagesList(history, history.currentId) as { role: string; content: unknown }[])
			.filter((message) => message.role === 'user' || message.role === 'assistant')
			.map((message) => ({
				role: message.role,
				content: typeof message.content === 'string' ? stripNonSpoken(message.content) : ''
			}))
			.filter((message) => message.content.trim());

	let liveChatInitPromise: Promise<string | null> | null = null;

	const ensureLiveChat = async (): Promise<string | null> => {
		if ($chatId) return $chatId;
		if ($temporaryChatEnabled) return null;
		if (!liveChatInitPromise) {
			liveChatInitPromise = Promise.resolve(initChatHandler(history))
				.then((id) => id || $chatId || null)
				.catch(() => null)
				.finally(() => {
					liveChatInitPromise = null;
				});
		}
		return await liveChatInitPromise;
	};

	const requestLiveChatTitle = (targetChatId: string) => {
		if (!targetChatId || targetChatId === 'local' || $temporaryChatEnabled) return;
		void fetch(`${WEBUI_API_BASE_URL}/live/chats/${encodeURIComponent(targetChatId)}/title`, {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json',
				...(localStorage.token ? { Authorization: `Bearer ${localStorage.token}` } : {})
			},
			body: JSON.stringify({ title_auto: $settings?.title?.auto ?? true })
		}).catch(() => undefined);
	};

	const LIVE_VOICE_MODEL_ID = 'gemini-live';

	const appendLiveTurn = async ({ user, assistant }: { user: string; assistant: string }) => {
		const messages = [];
		if (user) messages.push({ role: 'user', content: user });
		// 实时语音的回复是 Gemini Live 说的，不记成对话里选中的模型（否则看起来像那个模型答的，
		// 「继续」「重新生成」也会拿它去接）。liveVoice 标记给重新生成、继续用。
		if (assistant)
			messages.push({
				role: 'assistant',
				content: assistant,
				model: LIVE_VOICE_MODEL_ID,
				modelName: 'Gemini Live',
				model_ref: undefined,
				liveVoice: true
			});
		if (!messages.length) return;
		if (liveChatInitPromise) await liveChatInitPromise;
		await addMessages({
			modelId: selectedModels.find(Boolean) ?? '',
			parentId: history.currentId,
			messages
		});
		requestLiveChatTitle($chatId);
	};

	const consumeGeminiImageDelta = (
		messageId: string,
		imageDelta: any
	): { type: 'image'; url: string } | null => {
		if (!imageDelta || typeof imageDelta !== 'object') {
			return null;
		}

		const imageId = typeof imageDelta.id === 'string' && imageDelta.id ? imageDelta.id : null;
		if (!imageId) {
			return null;
		}

		let messageImages = pendingGeminiImages.get(messageId);
		if (!messageImages) {
			messageImages = new Map<string, PendingGeminiImage>();
			pendingGeminiImages.set(messageId, messageImages);
		}

		const mimeType =
			typeof imageDelta.mime_type === 'string' && imageDelta.mime_type
				? imageDelta.mime_type
				: 'image/png';
		const data = typeof imageDelta.data === 'string' ? imageDelta.data : '';
		const pending = messageImages.get(imageId) ?? { mimeType, parts: [] };

		pending.mimeType = mimeType || pending.mimeType;
		if (data) {
			pending.parts.push(data);
		}
		messageImages.set(imageId, pending);

		if (imageDelta.final !== true) {
			return null;
		}

		const imageFile = {
			type: 'image' as const,
			url: buildImageDataUrl(pending.mimeType, pending.parts.join(''))
		};
		messageImages.delete(imageId);
		if (messageImages.size === 0) {
			pendingGeminiImages.delete(messageId);
		}
		return imageFile;
	};

	const clearPendingGeminiImages = (messageId: string, warnOnIncomplete = false) => {
		const messageImages = pendingGeminiImages.get(messageId);
		if (!messageImages) {
			return;
		}
		if (warnOnIncomplete && messageImages.size > 0) {
			console.warn('Discarding incomplete streamed Gemini image(s)', {
				messageId,
				count: messageImages.size
			});
		}
		pendingGeminiImages.delete(messageId);
	};

	const getHistoryMessage = (messageId: string | null | undefined) =>
		messageId ? ((history.messages ?? {}) as Record<string, any>)?.[messageId] : null;

	const isResponseStopped = (message: any) => message?.stopped === true || message?.stoppedByUser === true;

	const isUnresolvedEmptyAssistantMessage = (message: any) => {
		if (message?.role !== 'assistant' || isResponseStopped(message)) {
			return false;
		}

		if (`${message?.content ?? ''}`.trim() || message?.error || message?.completedAt) {
			return false;
		}

		if (messageHasVisibleFiles(message?.files)) {
			return false;
		}

		const statuses = Array.isArray(message?.statusHistory)
			? message.statusHistory
			: message?.status
				? [message.status]
				: [];

		return statuses.some((status) => status?.done === false && !status?.hidden);
	};

	const markUnresolvedEmptyAssistantMessage = (message: any) => {
		message.done = true;
		message.error = {
			type: 'generation_interrupted',
			title: $i18n.t('Generation was interrupted. Please retry.'),
			body: $i18n.t(
				'This reply started but did not receive a final response from the backend. It has been closed so the chat will not stay stuck.'
			),
			content: $i18n.t('Generation was interrupted. Please retry.'),
			reasons: ['api_upstream_error', 'proxy_error'],
			suggestion: 'retry_or_switch'
		};
	};

	const currentStopReplies = (): string[] => {
		const current = getHistoryMessage(history.currentId);
		const parent = current?.role === 'assistant' ? getHistoryMessage(current.parentId) : current;
		const ids = new Set<string>(parent?.childrenIds ?? []);
		if (current?.role === 'assistant') ids.add(current.id);
		return [...ids].filter((id) => {
			const reply = getHistoryMessage(id);
			return reply?.role === 'assistant' && reply.done !== true && !isResponseStopped(reply);
		});
	};

	const acknowledgeResponseStop = async (id: string, current: () => boolean) => {
		await releaseResponseAnimationController(id);
		const message = getHistoryMessage(id);
		if (!current() || !message || message.done === true) return;
		clearPendingGeminiImages(id, true);
		const completedAt = Date.now() / 1000;
		if (message.discussion?.enabled) {
			message.discussion = { ...message.discussion, status: 'stopped', updatedAt: Math.floor(completedAt) };
		}
		commitHistoryMessage({ ...message, done: true, stopped: true, stoppedByUser: true, completedAt });
		ownedResponseMessageIds.delete(id);
		if ($chatId && $chatId !== 'local' && !$temporaryChatEnabled) await saveChatHandler($chatId, history);
	};

	const chatCompletionEventHandler = async (data, message, chatId) => {
		const {
			id,
			done,
			choices,
			content,
			sources,
			error,
			usage,
			files,
			discussion,
			hermes_run,
			team_dispatch,
			auto_route,
			mode_dispatch
		} = data;
		if (isResponseStopped(message)) return;

		if (files) {
			message.files = mergeMessageFiles(message.files, files);
			if (shouldAutoScrollOnStreaming()) {
				scrollToBottom();
			}
		}

		if (discussion) {
			message.discussion = structuredClone(discussion);
		}

		if (error) {
			clearPendingGeminiImages(message.id, true);
			if (typeof error === 'object' && error !== null && 'content' in error) {
				message.error = error;
			} else {
				await handleOpenAIError(error, message);
			}
		}

		if (sources) {
			message.sources = sources;
		}

		if (choices) {
			if (choices[0]?.message?.content) {
				await releaseResponseAnimationController(message.id, { flush: false });
				appendAnimatedMessageContent(message, choices[0]?.message?.content);
			} else {
				const delta = choices[0]?.delta ?? {};
				const imageFile = consumeGeminiImageDelta(message.id, delta?.image);
				if (imageFile) {
					message.files = mergeMessageFiles(message.files, [imageFile]);
					if (shouldAutoScrollOnStreaming()) {
						scrollToBottom();
					}
				}

				const value = delta?.content ?? '';
				if (!value) {
					// Partial image chunks are buffered until the final fragment arrives.
				} else {
					getResponseAnimationController(message).enqueue(value);
				}
			}
		}

		if (typeof content === 'string') {
			// Cumulative server snapshots repair gaps left by missed stream events.
			await releaseResponseAnimationController(message.id, { flush: false });
			message.content = content;

			if (navigator.vibrate && ($settings?.hapticFeedback ?? false)) {
				navigator.vibrate(5);
			}

			emitLatestMessageSentence(message);
		}

		if (usage) {
			message.usage = usage;
		}

		if (hermes_run && typeof hermes_run === 'object') {
			// The start event binds guidance to this run. The end event disables
			// steering even while the reply streams its post-processing step.
			message.hermesRun = { ...(message.hermesRun ?? {}), ...hermes_run };
		}

		if (auto_route && typeof auto_route.id === 'string') {
			// mode 'hermes': Hermes answers in this very reply, under the routing strip
			message.auto_route =
				auto_route.mode === 'hermes' ? { id: auto_route.id, mode: 'hermes' } : { id: auto_route.id };
		}
		if (team_dispatch && typeof team_dispatch === 'object' && team_dispatch.team_id) {
			// 派发方式「协作台」: this reply is a team's card (TeamChatCard), not a Hermes answer.
			message.team_dispatch = { team_id: String(team_dispatch.team_id) };
		}

		if (
			mode_dispatch &&
			typeof mode_dispatch === 'object' &&
			(mode_dispatch.kind === 'answer' || mode_dispatch.kind === 'discuss') &&
			mode_dispatch.chat_id
		) {
			// 派发方式「精答」/「讨论」: this reply is the run's card (ModeDispatchCard).
			message.mode_dispatch = { kind: mode_dispatch.kind, chat_id: String(mode_dispatch.chat_id) };
		}

		// tokens collect for a frame; the end of the reply and an error go at once
		commitHistoryMessage(message, { streaming: !done && !error });

		if (done) {
			const shouldFinalize = ownedResponseMessageIds.delete(message.id);
			await releaseResponseAnimationController(message.id);
			clearPendingGeminiImages(message.id, true);
			message.done = true;
			message.completedAt = data.completedAt ?? message.completedAt ?? Date.now() / 1000;
			commitHistoryMessage(message);
			await tick();
			if ($chatId !== chatId || !history.messages[message.id]) return;
			liveChatSync.request();
			if (!shouldFinalize) {
				if (shouldAutoScrollOnStreaming()) scrollToBottom();
				return;
			}

			const pendingSteer = message.hermesRun?.pending_steer;
			if (typeof pendingSteer === 'string' && pendingSteer.trim()) {
				// hermes accepted this guidance after its final reply and never
				// read it. Hand it back rather than let the quote in the
				// transcript suggest it was followed.
				if (!prompt.trim()) {
					prompt = pendingSteer;
					toast.warning(
						$i18n.t('Guidance not read: the task finished first. It is back in the composer.')
					);
				} else {
					toast.warning(
						$i18n.t('Guidance not read: the task finished first. Send it again if still needed.')
					);
				}
			}

			if ($settings.responseAutoCopy) {
				void copyToClipboard(message.content).then((ok) => {
					if (!ok) toast.error($i18n.t('Failed to copy'));
				});
			}

			if ($settings.responseAutoPlayback && !$showCallOverlay) {
				await tick();
				document.getElementById(`speak-button-${message.id}`)?.click();
			}

			// J-3-03: Skip final TTS sentence parsing for non-voice users
			if ($showCallOverlay || $settings?.responseAutoPlayback) {
				// Emit chat event for TTS
				let lastMessageContentPart =
					getMessageContentParts(
						message.content,
						$config?.audio?.tts?.split_on ?? 'punctuation'
					)?.at(-1) ?? '';
				if (lastMessageContentPart) {
					eventTarget.dispatchEvent(
						new CustomEvent('chat', {
							detail: { id: message.id, content: lastMessageContentPart }
						})
					);
				}
			}
			eventTarget.dispatchEvent(
				new CustomEvent('chat:finish', {
					detail: {
						id: message.id,
						content: message.content
					}
				})
			);
			activeChatIds.update((ids) => {
				ids.delete($chatId);
				return new Set(ids);
			});

			await chatCompletedHandler(
				chatId,
				message.model,
				message.id,
				createMessagesList(history, message.id)
			);
		}

		if (shouldAutoScrollOnStreaming()) {
			scrollToBottom();
		}
	};

	//////////////////////////
	// Chat functions
	//////////////////////////

	let workStarting = false;
	const startWorkCommand = async (
		work: NonNullable<ReturnType<typeof parseWorkCommand>>,
		sendFiles: any[],
		consume: () => void,
		sameVisit: () => boolean
	) => {
		if (!work.goal) {
			toast.info(WORK_USAGE);
			return;
		}
		if (workStarting) return;
		workStarting = true;
		try {
			const team = await createTeam(
				localStorage.token,
				work.goal,
				$chatId || null,
				null,
				null,
				true,
				workFileIds(sendFiles),
				[],
				false,
				'work',
				work.runnerPrefs,
				work.preset ?? ''
			);
			consume();
			chatListRefreshRevision.update((value) => value + 1);
			const presetNote =
				work.preset === 'deep' ? '（深度多模型）' : work.preset === 'fast' ? '（快速精简）' : '';
			toast.success(`已交给工作流${presetNote}「${team.title}」，进度在对话里的卡片上`);
			if (sameVisit() && !$chatId && !prompt && !files.length && team.chat_id) await goto(`/c/${team.chat_id}`);
		} catch (error) {
			toast.error(`没能发起工作流：${(error as any)?.message ?? error}`);
		} finally {
			workStarting = false;
		}
	};

	// /steer may answer after navigation, a branch switch, a natural finish or
	// a new draft. The receipt belongs only to this visit, reply and run.
	const steerRunningReply = async (text: string, fromQueue: boolean) => {
		const chat = $chatId;
		const owner = $user?.id;
		const visit = activeChatLoadToken;
		const replyId = history.currentId;
		const draft = prompt;
		const draftRevision = steerDraftRevision;
		const draftFiles = [...files];
		const submittedDraft =
			!fromQueue &&
			(text === draft ||
				(($settings?.richTextInput ?? true) && text === draft.replaceAll('\n\n', '\n')));
		const runIdFor = (message: { hermesRun?: { run_id?: string | null } } | null) =>
			message?.hermesRun?.run_id ??
			$hermesActiveRuns.find((run) => run.chat_id === chat && run.message_id === replyId)?.run_id ??
			null;
		const runId = runIdFor(getHistoryMessage(replyId));
		if (!chat || !replyId || typeof runId !== 'string' || !runId.trim()) {
			toast.error($i18n.t('Guidance not sent: waiting for the task ID. Your text is kept.'));
			return;
		}
		const originatingReply = () => {
			if (
				$chatId !== chat ||
				$user?.id !== owner ||
				activeChatLoadToken !== visit ||
				history.currentId !== replyId
			)
				return null;
			const reply = getHistoryMessage(replyId);
			if (
				reply?.role !== 'assistant' ||
				reply.done ||
				reply.hermesRun?.active === false ||
				isResponseStopped(reply)
			)
				return null;
			return runIdFor(reply) === runId ? reply : null;
		};

		try {
			const receipt = await steerHermesRun(localStorage.token, chat, replyId, runId, text);
			const reply = originatingReply();
			if (!reply) return;
			if (receipt?.accepted !== true || receipt.run_id !== runId) {
				throw new Error('Unexpected Hermes /steer receipt');
			}
			// Text-only guidance consumes no attachments (including failed ones).
			// A queued or external send can also differ from the visible composer.
			if (
				submittedDraft &&
				steerDraftRevision === draftRevision &&
				prompt === draft &&
				files.length === draftFiles.length &&
				files.every((file, i) => file === draftFiles[i])
			) {
				prompt = '';
				if (!files.some((file) => !isFailedUploadFile(file))) {
					void cloudDraft?.clear?.();
				}
			}
			toast.success($i18n.t('Guidance sent to the running task'));
		} catch (error) {
			const reply = originatingReply();
			// Errors carry no run ID. If the observed run changed, they cannot be
			// attributed to the reply now on screen, even when its ID is unchanged.
			if (!reply) return;
			if (error instanceof HermesSteerError && error.code === 'steer_target_changed') {
				toast.error(
					$i18n.t(
						'Guidance not sent: the task changed. Your text is kept. Refresh the chat before sending again.'
					)
				);
				return;
			}
			// A timeout or malformed receipt does not prove that the run ended.
			if (error instanceof HermesSteerError && error.runEnded) {
				reply.hermesRun = { ...(reply.hermesRun ?? {}), active: false, reason: 'steer_rejected' };
				commitHistoryMessage(reply);
				toast.error(
					$i18n.t(
						'Guidance not delivered: the task is no longer taking input. Your text is kept; send it again to queue it as a new message.'
					)
				);
			} else {
				const detail = error instanceof HermesSteerError ? error.detail : String(error);
				toast.error($i18n.t('Guidance could not be sent: {{error}}', { error: detail }));
			}
		}
	};

	const submitPrompt = async (
		userPrompt,
		{
			referenceFiles: referenceFilesOverride = null,
			hermesOptions: hermesOptionsOverride = undefined,
			queuedFiles = null,
			queuedRoute = null,
			onAdmitted = undefined
		}: {
			referenceFiles?: any[] | null;
			// Taken when the message was queued.
			hermesOptions?: HermesRunOptions | null;
			// A queued message going out: its own files, and the input (what the
			// person is typing meanwhile) is left alone.
			queuedFiles?: any[] | null;
			queuedRoute?: QueueRoute | null;
			onAdmitted?: () => void;
		} = {}
	) => {
		const fromQueue = Array.isArray(queuedFiles);
		const sendFiles = [...(fromQueue ? queuedFiles! : files)];
		const chat = $chatId, owner = $user?.id, visit = activeChatLoadToken;
		const sameVisit = () => chat === $chatId && owner === $user?.id && visit === activeChatLoadToken;
		const draft = prompt, textRevision = composerTextRevision;
		const belongsToDraft = userPrompt === draft ||
			(($settings?.richTextInput ?? true) && userPrompt === draft.replaceAll('\n\n', '\n'));
		const capturedReferences = (referenceFilesOverride ?? activeImageGenerationReferenceFiles)
			.map((file) => normalizeInputFileForMessage(file));
		if (!fromQueue && waitingForUploads) {
			toast.info($i18n.t('The previous message is still waiting for its attachments to upload.'));
			return;
		}
		if (!fromQueue && hasUploadingFiles(sendFiles)) {
			waitingForUploads = true;
			toast.info($i18n.t('Sending once the attachments finish uploading.'));
			try {
				const modelOptions = () => JSON.stringify([selectedModels, atSelectedModel, multiModelDiscussionEnabled, hermesOptions]);
				const target = modelOptions();
				const cancelled = () => !sameVisit() || target !== modelOptions() ||
					sendFiles.some((file) => !files.includes(file));
				const outcome = await waitForUploads(() => sendFiles, cancelled);
				if (outcome !== 'ready' || cancelled()) {
					if (sameVisit()) toast.warning($i18n.t(outcome === 'timeout'
						? 'Attachments did not finish uploading. Review your draft and send again.'
						: 'The attachments or send settings changed. Review your draft and send again.'));
					return;
				}
			} finally {
				waitingForUploads = false;
			}
		}
		const messages = createMessagesList(history, history.currentId);
		// Queue items keep their resolved selection IDs; never guess another provider by display name.
		if (queuedRoute && queuedRoute.features !== queueFeatureIntent()) {
			toast.warning('排队时的联网、工具或生图模式已改变；消息未发送。请编辑后确认，或恢复原设置再重试。');
			return;
		}
		if (queuedRoute && (!queuedRoute.ids.length || queuedRoute.ids.some((id) =>
			!($models ?? []).some((m) => getModelSelectionId(m) === id)))) {
			toast.warning('排队时选择的模型已不可用；消息未发送。请编辑并重新选择模型。'); return;
		}
		const blockingSelection = queuedRoute ? null : findBlockingSelectedModelResolution();
		const _selectedModels = queuedRoute?.ids ?? selectedModels.map((modelId, index) => {
			const resolution = resolveSelectedModel(modelId, index);
			return resolution.status === 'resolved' ? resolution.value : '';
		});

		const failedFiles = sendFiles.filter((file) => isFailedUploadFile(file));
		const validFiles = sendFiles.filter((file) => !isFailedUploadFile(file));
		const referenceFiles = referenceFilesOverride !== null || validFiles.length === 0 ? capturedReferences : [];
		const consume = () => {
			if (fromQueue || !sameVisit()) return;
			if (belongsToDraft && textRevision === composerTextRevision && prompt === draft) prompt = '';
			files = files.filter((item) => !validFiles.includes(item));
			if (!prompt.trim() && !files.some((file) => !isFailedUploadFile(file))) {
				void cloudDraft?.clear?.();
			}
		};

		if (userPrompt === '' && validFiles.length === 0 && referenceFiles.length === 0) {
			if (failedFiles.length > 0) {
				toast.warning(
					$i18n.t(
						'All selected files failed to upload or index. Remove them or upload them again before sending.'
					)
				);
				return;
			}
			toast.error($i18n.t('Please enter a prompt'));
			return;
		}
		if (blockingSelection) {
			await promptModelResolution(blockingSelection.resolution, blockingSelection.index);
			return;
		}
		if (!queuedRoute && JSON.stringify(selectedModels) !== JSON.stringify(_selectedModels)) {
			selectedModels = _selectedModels;
		}
		if (queuedRoute ? queuedRoute.discussion : multiModelDiscussionEnabled && atSelectedModel === undefined) {
			const discussionSelectionIds = getUniqueModelIds(_selectedModels);
			if (_selectedModels.includes('') || discussionSelectionIds.length < 2) {
				toast.error($i18n.t('Select at least 2 models to start a discussion'));
				return;
			}
		}
		if (_selectedModels.includes('')) {
			toast.error(
				hasNoModels($models, $modelsStatus)
					? noModelsMessage($user)
					: $i18n.t('Model not selected')
			);
			return;
		}

		// An empty failed reply is left out of the request. Hermes keeps the
		// conversation itself, and its error texts ask for a "继续", so a new
		// message goes through; other models would get two user turns in a row.
		if (
			messages.length != 0 &&
			messages.at(-1).error &&
			!messages.at(-1).content &&
			!isHermesAgentModelId(messages.at(-1).model, $config?.hermes_agent_model_ids)
		) {
			// Error in response
			toast.error($i18n.t(`Oops! There was an error in the previous response.`));
			return;
		}
		if (
			validFiles.length > 0 &&
			validFiles.filter((file) => file.status === 'uploading').length > 0
		) {
			toast.error(
				$i18n.t(`Oops! There are files still uploading. Please wait for the upload to complete.`)
			);
			return;
		}
		if (
			($config?.file?.max_count ?? null) !== null &&
			validFiles.length + referenceFiles.length + chatFiles.length > $config?.file?.max_count
		) {
			toast.error(
				$i18n.t(`You can only chat with a maximum of {{maxCount}} file(s) at a time.`, {
					maxCount: $config?.file?.max_count
				})
			);
			return;
		}

		// `/work 需求`: the 协作台's work workflow, its card in this chat (a new chat when none is open).
		const work = fromQueue ? null : parseWorkCommand(userPrompt);
		if (work) {
			await startWorkCommand(work, validFiles, consume, sameVisit);
			return;
		}

		const hasPendingTask = Array.isArray(taskIds) && taskIds.length > 0;
		const hasRunningResponse = messages.length !== 0 && messages.at(-1).done != true;
		if (hasPendingTask || hasRunningResponse) {
			if (onAdmitted) return; // A drained item cannot be steered or queued a second time.
			// The composer offered "steer" (a hermes run is executing): send the
			// text into that run. Text with files, or a reply that is not a
			// steerable hermes run, is queued for after the reply as before.
			if (
				hermesRunActive &&
				hasRunningResponse &&
				validFiles.length === 0 &&
				referenceFiles.length === 0
			) {
				await steerRunningReply(userPrompt, fromQueue || textRevision !== composerTextRevision);
				return; // Even an ambiguous receipt must never queue or replay this guidance.
			}
			if ($settings?.enableMessageQueue ?? true) {
				const ids = atSelectedModel !== undefined ? [getModelSelectionId(atSelectedModel)] : [..._selectedModels];
				const route: QueueRoute = {ids, features:queueFeatureIntent(), labels: ids.map((id) => {
					const model = ($models ?? []).find((m) => getModelSelectionId(m) === id);
					return model ? getModelChatDisplayName(model) || id : id;
				}), discussion: atSelectedModel === undefined && multiModelDiscussionEnabled, mentioned: atSelectedModel !== undefined};
				const queuedFiles = validFiles.map((file) => normalizeInputFileForMessage(file));
				if (failedFiles.length > 0) {
					toast.warning(buildIgnoredFailedFilesMessage(failedFiles, $i18n.t.bind($i18n)));
				}
				messageQueue = [
					...messageQueue,
					{
						id: uuidv4(),
						route,
						chatId: $chatId || '',
						prompt: userPrompt,
						files: queuedFiles,
						referenceFiles,
						hermesOptions: fromQueue
							? hermesOptionsOverride ?? null
							: takeHermesOptionsForMessage(userPrompt)
					}
				];
				consume();
				return;
			}

			if (!(await stopResponse())) return;
			await tick();
		}


		// Reset chat input textarea
		if (!fromQueue && !($settings?.richTextInput ?? true)) {
			const chatInputElement = document.getElementById('chat-input');

			if (chatInputElement) {
				await tick();
				chatInputElement.style.height = '';
			}
		}

		if (!sameVisit()) return;
		if (failedFiles.length > 0) {
			toast.warning(buildIgnoredFailedFilesMessage(failedFiles, $i18n.t.bind($i18n)));
		}

		const _files = validFiles.map((file) => normalizeInputFileForMessage(file));
		// vault_note: an Obsidian note picked with # (its text rides along like a document)
		chatFiles.push(
			..._files.filter((item) => ['doc', 'file', 'collection', 'vault_note'].includes(item.type))
		);
		chatFiles = chatFiles.filter(
			// Remove duplicates
			(item, index, array) =>
				array.findIndex((i) => JSON.stringify(i) === JSON.stringify(item)) === index
		);


		const finishFirstMessageMotion = messages.length === 0 && !fromQueue ? captureFirstMessage() : null;

		// Create user message
		const sentHermesOptions =
			hermesOptionsOverride !== undefined
				? hermesOptionsOverride
				: takeHermesOptionsForMessage(userPrompt);
		// The composer's Hermes chip shows the gateway cannot be reached: the message still goes
		// (the start is retried for about a minute), with a word that it may take a while.
		if (showHermesOptions && !isPortableModeDispatch(sentHermesOptions?.dispatch)) {
			noticeHermesDownOnSend();
		}
		const sendsImage = canUseChatImageGeneration() && isImageGenerationActiveForRequest();
		let userMessageId = uuidv4();
		let userMessage = {
			id: userMessageId,
			parentId: messages.length !== 0 ? messages.at(-1).id : null,
			childrenIds: [],
			role: 'user',
			content: userPrompt,
			files: _files.length > 0 ? _files : undefined,
			timestamp: Math.floor(Date.now() / 1000), // Unix epoch
			models: queuedRoute?.ids ?? selectedModels,
			...(sentHermesOptions ? { hermesOptions: sentHermesOptions } : {}),
			// Sent to the image model: the earlier images this message edits (none
			// when the reference was dismissed). Regenerating uses them again, and
			// the server takes the sources from this message alone.
			...(sendsImage
				? { imageReferences: referenceFiles.map((file) => normalizeInputFileForMessage(file)) }
				: {})
		};

		// Add message to history and Set currentId to messageId
		history.messages[userMessageId] = userMessage;
		history.currentId = userMessageId;
		onAdmitted?.();
		consume();
		if (finishFirstMessageMotion) {
			await tick();
			if (!sameVisit()) return;
			finishFirstMessageMotion();
		}

		// Append messageId to childrenIds of parent message
		if (messages.length !== 0) {
			history.messages[messages.at(-1).id].childrenIds.push(userMessageId);
		}

		// focus on chat input
		const chatInput = document.getElementById('chat-input');
		chatInput?.focus();

		saveSessionSelectedModels();

		try {
			await sendPrompt(history, userPrompt, userMessageId, { newChat: true, referenceFiles, ...(queuedRoute ? { queuedRoute } : {}) });
		} catch (error) {
			await recoverFromFailedSend(error, userMessageId, userPrompt, validFiles);
		}
	};

	// fetch() rejects with a TypeError when the request cannot be made at all
	// (Chrome "Failed to fetch", Firefox "NetworkError…", Safari "Load failed").
	const isNetworkFailure = (error: unknown): boolean =>
		error instanceof TypeError && /failed to fetch|networkerror|load failed/i.test(error.message);

	// A send that throws before the reply is under way (the new chat could not be
	// created: server restarting, network down) used to leave the reply spinning
	// on "waiting for the model" with the prompt already cleared.
	const recoverFromFailedSend = async (
		error: unknown,
		userMessageId: string,
		userPrompt: string,
		sentFiles: any[] = []
	) => {
		console.error(error);
		const detail =
			typeof error === 'string'
				? error
				: isNetworkFailure(error)
					? $i18n.t('Network Problem')
					: error instanceof Error
						? error.message
						: typeof (error as any)?.detail === 'string'
							? (error as any).detail
							: `${error}`;
		const userMessage = history.messages[userMessageId];
		if (!userMessage) return;

		if (userMessage.parentId === null && !$chatId) {
			// Nothing was saved: take the turn back and return the prompt to the input.
			for (const id of userMessage.childrenIds ?? []) {
				delete history.messages[id];
			}
			delete history.messages[userMessageId];
			history.currentId = null;
			history = history;
			prompt = prompt.trim() ? [userPrompt, prompt].filter(Boolean).join('\n\n') : userPrompt;
			files = [...sentFiles.filter((item) => !files.includes(item)), ...files];
			// The dispatch went with the message; it comes back with the prompt.
			if (userMessage.hermesOptions?.dispatch && !hermesOptions.dispatch) {
				hermesOptions = {
					...hermesOptions,
					dispatch: hermesDispatchToRestore(userMessage.hermesOptions)
				};
			}
			toast.error($i18n.t('Message not sent: {{error}}', { error: detail }));
			return;
		}

		for (const id of userMessage.childrenIds ?? []) {
			const responseMessage = history.messages[id];
			if (responseMessage && responseMessage.done !== true) {
				await handleOpenAIError(isNetworkFailure(error) ? error : detail, responseMessage);
			}
		}
		history = history;
	};

	const sendPrompt = async (
		_history,
		prompt: string,
		parentId: string,
		{ modelId = null, modelIdx = null, newChat = false, referenceFiles = [], queuedRoute = null as QueueRoute | null } = {}
	) => {
		if (autoScroll) {
			scrollToBottom();
		}

		let _chatId = $chatId;
		_history = structuredClone(_history);
		if (referenceFiles.length === 0 && _pendingImageSourceScope !== 'none') {
			referenceFiles = getMessageImageReferences(_history.messages?.[parentId]) ?? [];
		}

		const responseMessageIds: Record<PropertyKey, string> = {};
		// If modelId is provided, use it, else use selected model
		let selectedModelIds = [];
		if (modelId) {
			const requestedModelId = `${modelId ?? ''}`.trim();
			const requestedModelIndex = Number.isInteger(Number(modelIdx)) ? Number(modelIdx) : 0;
			const sourceMessage =
				Object.values(history.messages).find(
					(message: any) =>
						message?.role === 'assistant' &&
						message?.model === requestedModelId &&
						getMessageModelIndex(message, requestedModelIndex) === requestedModelIndex
				) ??
				Object.values(history.messages).find(
					(message: any) => message?.role === 'assistant' && message?.model === requestedModelId
				);
			const resolution = resolveMessageModelForAction(
				{
					model: requestedModelId,
					model_ref: (sourceMessage as any)?.model_ref,
					modelName: (sourceMessage as any)?.modelName
				},
				requestedModelIndex
			);
			if (sourceMessage && resolution.status === 'resolved') {
				applyResolvedMessageModel(sourceMessage, resolution);
			}
			if (isBlockingModelResolution(resolution) || resolution.status !== 'resolved') {
				await promptModelResolution(resolution, requestedModelIndex);
				return;
			}
			selectedModelIds = [resolution.value];
		} else if (queuedRoute) {
			selectedModelIds = [...queuedRoute.ids];
		} else {
			const rawSelectedModelIds =
				atSelectedModel !== undefined ? [getModelSelectionId(atSelectedModel)] : selectedModels;
			for (const [index, rawModelId] of rawSelectedModelIds.entries()) {
				const resolution =
					atSelectedModel !== undefined
						? resolveChatModelSelection($models, { value: rawModelId })
						: resolveSelectedModel(rawModelId, index);
				if (isBlockingModelResolution(resolution) || resolution.status !== 'resolved') {
					await promptModelResolution(resolution, index);
					return;
				}
				selectedModelIds.push(resolution.value);
			}
			if (
				atSelectedModel === undefined &&
				JSON.stringify(selectedModels) !== JSON.stringify(selectedModelIds)
			) {
				selectedModels = selectedModelIds;
			}
		}

		const shouldUseMultiModelDiscussion =
			!modelId && (queuedRoute ? queuedRoute.discussion : atSelectedModel === undefined && multiModelDiscussionEnabled);
		if (shouldUseMultiModelDiscussion) {
			const discussionParticipantIds = getDiscussionParticipantIds(selectedModelIds);
			if (discussionParticipantIds.length < 2) {
				toast.error($i18n.t('Select at least 2 models to start a discussion'));
				return;
			}

			if (selectedModelIds.length > discussionParticipantIds.length) {
				toast.info(
					$i18n.t('Discussion uses the first {{count}} selected models', {
						count: MULTI_MODEL_DISCUSSION_MAX_MODELS
					})
				);
			}

			const finalModelId = discussionParticipantIds[0];
			const finalModel = getModelById(finalModelId);
			if (!finalModel) {
				toast.error($i18n.t(`Model {{modelId}} not found`, { modelId: finalModelId }));
				return;
			}

			const responseMessageId = uuidv4();
			const responseMessage = {
				parentId: parentId,
				id: responseMessageId,
				childrenIds: [],
				role: 'assistant',
				content: '',
				model: getModelRequestId(finalModel),
				modelName: getModelChatDisplayName(finalModel) || finalModel.id,
				...(getModelRef(finalModel) ? { model_ref: getModelRef(finalModel) } : {}),
				modelIdx: 0,
				userContext: null,
				timestamp: Math.floor(Date.now() / 1000),
				discussion: buildInitialDiscussionState(discussionParticipantIds),
				...(_pendingInstruction ? { instruction: _pendingInstruction } : {})
			};

			history.messages[responseMessageId] = responseMessage;
			history.currentId = responseMessageId;

			if (parentId !== null && history.messages[parentId]) {
				history.messages[parentId].childrenIds = [
					...history.messages[parentId].childrenIds,
					responseMessageId
				];
			}
			history = history;

			if (newChat && _history.messages[_history.currentId].parentId === null) {
				_chatId = await initChatHandler(_history);
			}

			await tick();

			_history = structuredClone(history);
			await saveChatHandler(_chatId, _history);
			const requestHistory: any = appendReferenceFilesToRequestHistory(
				_history,
				parentId,
				referenceFiles
			);

			const messages: any[] = createMessagesList(requestHistory, parentId);
			const hasImages = messages.some((message: any) =>
				message.files?.some((file: any) => file.type === 'image')
			);
			if (hasImages) {
				for (const participantId of discussionParticipantIds) {
					const participantModel = getModelById(participantId);
					if (participantModel && !(participantModel.info?.meta?.capabilities?.vision ?? true)) {
						toast.warning(
							$i18n.t('Model {{modelName}} is not vision capable', {
								modelName: getModelChatDisplayName(participantModel) || participantModel.id
							})
						);
					}
				}
			}

			let userContext = null;
			if ($settings?.memory ?? false) {
				const res = await queryMemory(localStorage.token, prompt).catch((error) => {
					toast.error(formatError(error));
					return null;
				});
				userContext = formatMemoryContext(res);
			}

			_history.messages[responseMessageId].userContext = userContext;
			(requestHistory.messages as Record<string, any>)[responseMessageId].userContext = userContext;
			history.messages[responseMessageId].userContext = userContext;

			const chatEventEmitter = await getChatEventEmitter(getModelRequestId(finalModel), _chatId);

			// a failed send must not leave the once-a-second usage ping running for good
			try {
				resetAutoScrollLock();
				scrollToBottom();
				await sendPromptSocket(requestHistory, finalModel, responseMessageId, _chatId, {
					discussion: buildDiscussionRequestPayload(discussionParticipantIds)
				});
			} finally {
				if (chatEventEmitter) clearInterval(chatEventEmitter);
			}

			currentChatPage.set(1);
			chats.set(await getChatList(localStorage.token, $currentChatPage));
			return;
		}

		// Create response messages for each selected model
		for (const [_modelIdx, modelId] of selectedModelIds.entries()) {
			const model = getModelById(modelId);

			if (model) {
				let responseMessageId = uuidv4();
				let responseMessage = {
					parentId: parentId,
					id: responseMessageId,
					childrenIds: [],
					role: 'assistant',
					content: '',
					model: getModelRequestId(model),
					modelName: getModelChatDisplayName(model) || model.id,
					...(getModelRef(model) ? { model_ref: getModelRef(model) } : {}),
					modelIdx: modelIdx ? modelIdx : _modelIdx,
					userContext: null,
					timestamp: Math.floor(Date.now() / 1000), // Unix epoch
					...(_pendingInstruction ? { instruction: _pendingInstruction } : {}),
					...(_pendingImageSourceScope ? { imageSourceScope: _pendingImageSourceScope } : {})
				};

				// Add message to history and Set currentId to messageId
				history.messages[responseMessageId] = responseMessage;
				history.currentId = responseMessageId;

				// Append messageId to childrenIds of parent message
				if (parentId !== null && history.messages[parentId]) {
					// Add null check before accessing childrenIds
					history.messages[parentId].childrenIds = [
						...history.messages[parentId].childrenIds,
						responseMessageId
					];
				}

				responseMessageIds[`${modelId}-${modelIdx ? modelIdx : _modelIdx}`] = responseMessageId;
			}
		}
		history = history;

		// Create new chat if newChat is true and first user message
		if (newChat && _history.messages[_history.currentId].parentId === null) {
			_chatId = await initChatHandler(_history);
		}

		await tick();

		_history = structuredClone(history);
		// Save chat after all messages have been created
		await saveChatHandler(_chatId, _history);
		const requestHistory: any = appendReferenceFilesToRequestHistory(
			_history,
			parentId,
			referenceFiles
		);

		await Promise.all(
			selectedModelIds.map(async (modelId, _modelIdx) => {
				console.log('modelId', modelId);
				const model = getModelById(modelId);

				if (model) {
					const messages: any[] = createMessagesList(requestHistory, parentId);
					// If there are image files, check if model is vision capable
					const hasImages = messages.some((message: any) =>
						message.files?.some((file: any) => file.type === 'image')
					);

					// 看图兜底: with a 看图模型 set, the server turns the images into words instead.
					if (
						hasImages &&
						!(model.info?.meta?.capabilities?.vision ?? true) &&
						!$config?.features?.vision_fallback
					) {
						toast.error(
							$i18n.t('Model {{modelName}} is not vision capable', {
								modelName: getModelChatDisplayName(model) || model.id
							})
						);
					}

					let responseMessageId =
						responseMessageIds[`${modelId}-${modelIdx ? modelIdx : _modelIdx}`];
					let responseMessage = (requestHistory.messages as Record<string, any>)[responseMessageId];

					let userContext = null;
					if ($settings?.memory ?? false) {
						if (userContext === null) {
							// The model's id: Hermes gets no second copy of its own 画像.
							const res = await queryMemory(localStorage.token, prompt, model.id).catch(
								(error) => {
									toast.error(formatError(error));
									return null;
								}
							);
							userContext = formatMemoryContext(res);
						}
					}
					responseMessage.userContext = userContext;

					const chatEventEmitter = await getChatEventEmitter(getModelRequestId(model), _chatId);

					try {
						resetAutoScrollLock();
						scrollToBottom();
						await sendPromptSocket(requestHistory, model, responseMessageId, _chatId);
					} finally {
						if (chatEventEmitter) clearInterval(chatEventEmitter);
					}
				} else {
					toast.error($i18n.t(`Model {{modelId}} not found`, { modelId }));
				}
			})
		);

		currentChatPage.set(1);
		chats.set(await getChatList(localStorage.token, $currentChatPage));
	};

	const sendPromptSocket = async (
		_history,
		model,
		responseMessageId,
		_chatId,
		options: { discussion?: any } = {}
	) => {
		ownedResponseMessageIds.add(responseMessageId);
		const responseMessage = _history.messages[responseMessageId];
		const files = structuredClone(chatFiles);
		// The hermes choices of the message this reply answers (regenerating
		// an older reply keeps its dispatch and model).
		const recordedHermesOptions = hermesOptionsForReply(
			_history.messages[responseMessage?.parentId]?.hermesOptions,
			hermesOptions
		);
		const replyHermesOptions = _pendingHermesModel
			? { ...recordedHermesOptions, ..._pendingHermesModel }
			: recordedHermesOptions;

		resetAutoScrollLock();
		scrollToBottom();
		eventTarget.dispatchEvent(
			new CustomEvent('chat:start', {
				detail: {
					id: responseMessageId
				}
			})
		);
		activeChatIds.update((ids) => {
			ids.add(_chatId);
			return new Set(ids);
		});
		await tick();

		const stream =
			params?.stream_response ??
			model?.info?.params?.stream_response ??
			$settings?.params?.stream_response ??
			true;

		const effectiveSystemPrompt = getEffectiveChatSystemPrompt();
		const userContext = responseMessage?.userContext ?? null;
		const templatedSystemPrompt = effectiveSystemPrompt
			? promptTemplate(
					effectiveSystemPrompt,
					$user?.name,
					$settings?.userLocation
						? await getAndUpdateUserLocation(localStorage.token).catch((err) => {
								console.error(err);
								return undefined;
							})
						: undefined
				)
			: '';
		const systemMessageContent = [
			templatedSystemPrompt,
			userContext ? `User Context:\n${userContext}` : ''
		]
			.filter((content) => content.trim())
			.join('\n\n');

		const conversationMessages = createMessagesList(_history, responseMessageId);
		const userTurnCount = countUserTurns(conversationMessages);
		const isPrimaryTitleModel =
			selectedModels[0] === getModelRequestId(model) || atSelectedModel !== undefined;
		const requestTitleGeneration = shouldRequestTitleGeneration({
			messages: conversationMessages,
			isPrimaryModel: isPrimaryTitleModel,
			isTemporaryChat: $temporaryChatEnabled
		});
		const isFirstUserTurn = userTurnCount === 1;

		let messages = [
			systemMessageContent
				? {
						role: 'system',
						content: systemMessageContent
					}
				: undefined,
			...conversationMessages.map((message) => ({
				...message,
				content: processDetails(message.content)
			}))
		].filter((message) => message);

		// 自定义上下文条数：只保留最近 N 条非系统消息，系统提示词始终保留
		const maxHistoryMessages =
			params?.max_history_messages ??
			$settings?.params?.max_history_messages ??
			null;
		if (typeof maxHistoryMessages === 'number' && maxHistoryMessages > 0) {
			const hasSystem = messages[0]?.role === 'system';
			const systemMsg = hasSystem ? messages[0] : null;
			const historyOnly = (hasSystem ? messages.slice(1) : messages).filter(
				(message, idx, arr) =>
					!(
						idx === arr.length - 1 &&
						message?.id === responseMessageId &&
						message?.role === 'assistant' &&
						!`${message?.content ?? ''}`.trim()
					)
			);
			const truncated = historyOnly.slice(-maxHistoryMessages);
			const fallbackUserMessage = historyOnly.findLast((message) => message?.role === 'user');
			const limitedHistory =
				truncated.some((message) => message?.role === 'user')
					? truncated
					: fallbackUserMessage
						? [
								...(truncated.some((message) => message?.id === fallbackUserMessage.id)
									? []
									: [fallbackUserMessage]),
								...truncated
							]
						: truncated;

			messages = systemMsg ? [systemMsg, ...limitedHistory] : limitedHistory;
		}

		const requestSkillIds = collectRequestSkillIds(messages);
		const requestedWebSearchMode = getRequestWebSearchMode(model);
		const imageGenerationActive = canUseChatImageGeneration()
			? isImageGenerationActiveForRequest()
			: false;
		// Sources come from the message being answered when it recorded them (A4);
		// a retry without the reference images sends none (and no forced edit route).
		const imageOptionsSent = imageGenerationActive
			? getImageGenerationOptionsPayload(
					_pendingImageSourceScope === 'none'
						? { source_scope: 'none' }
						: getMessageImageReferences(_history.messages?.[responseMessage?.parentId])
							? { source_scope: 'message' }
							: {}
				)
			: undefined;
		if (
			imageOptionsSent?.source_scope === 'none' &&
			/^edits?$/.test(`${imageOptionsSent.image_route_mode ?? ''}`)
		) {
			delete imageOptionsSent.image_route_mode;
		}
		if (imageOptionsSent) rememberChatImageOptions(imageOptionsSent);
		// Hermes is told which of its earlier replies the person stopped. A reply
		// stopped before it said anything was dropped as empty, and hermes then
		// merged the stopped request into the next message and ran it again.
		const hermesRequest = isHermesAgentModelId(
			getModelRequestId(model),
			$config?.hermes_agent_model_ids
		);
		const requestHermesOptions = hermesRequest
			? hermesRunOptionsForRequest(replyHermesOptions)
			: modeOptionsForRequest(replyHermesOptions);

		messages = messages
			.map((message, idx, arr) => {
				let textContent = stripSkillTagsFromText(message?.merged?.content ?? message.content);

				// Inject regeneration instruction into the last user message for API payload only
				if (
					_pendingInstruction &&
					message.role === 'user' &&
					idx === arr.findLastIndex((m) => m.role === 'user')
				) {
					textContent = `${textContent}\n\n${_pendingInstruction}`;
				}

				// An earlier researched reply says so: the request carries role and content only.
				if (message.role === 'assistant' && message.id !== responseMessageId) {
					const sourcesNote = sourcesHistoryNote(message.sources);
					if (sourcesNote && textContent) textContent = `${textContent}\n\n${sourcesNote}`;
				}

				const imageFiles = message.files?.filter((file) => file.type === 'image') ?? [];
				const includeImagesInContent =
					imageFiles.length > 0 && (message.role === 'user' || imageGenerationActive);

				return {
					role: message.role,
					...(includeImagesInContent
						? {
								content: [
									...(textContent
										? [
												{
													type: 'text',
													text: textContent
												}
											]
										: []),
									...imageFiles.map((file) => ({
										type: 'image_url',
										image_url: {
											url: buildModelImageRequestUrl(file)
										}
									}))
								]
							}
						: {
								content: textContent
							}),
					...(hermesRequest && message.role === 'assistant' && isResponseStopped(message)
						? { stopped: true }
						: {})
				};
			})
			.filter((message) => {
				if (message?.role === 'user' || message?.stopped) {
					return true;
				}
				if (Array.isArray(message?.content)) {
					return message.content.length > 0;
				}
				return message?.content?.trim();
			});

		submittingReplyIds.add(responseMessageId);
		const res = await generateOpenAIChatCompletion(
			localStorage.token,
			{
				stream: stream,
				model: getModelRequestId(model),
				messages: messages,
				...(options.discussion ? { discussion: options.discussion } : {}),
				// Hermes gets every choice; any other model only 精答 / 讨论 / 协作 (main.py hands
				// the message over instead of a model turn).
				...(requestHermesOptions ? { hermes_options: requestHermesOptions } : {}),
				params: {
					...$settings?.params,
					...params,
					...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}),
					...(maxThinkingTokens != null && maxThinkingTokens > 0
						? { thinking: { type: 'enabled', budget_tokens: maxThinkingTokens } }
						: {}),

					format: $settings.requestFormat ?? undefined,
					keep_alive: $settings.keepAlive ?? undefined,
					stop:
						(params?.stop ?? $settings?.params?.stop ?? undefined)
							? (params?.stop.split(',').map((token) => token.trim()) ?? $settings.params.stop).map(
									(str) => decodeURIComponent(JSON.parse('"' + str.replace(/\"/g, '\\"') + '"'))
								)
							: undefined
				},

				files: Array.isArray(files) ? files : [],
				tool_ids: selectedToolIds.length > 0 ? selectedToolIds : undefined,
				skill_ids: requestSkillIds.length > 0 ? requestSkillIds : undefined,
				skill_selection_touched: skillSelectionTouched ? true : undefined,
				tool_servers: $toolServers,

				features: {
					memory: $settings?.memory ?? false,
					html_visual_artifacts: serializeHtmlVisualMode($settings?.htmlVisualArtifacts),
					html_visual_surface: 'halowebui-web',
					image_generation: imageGenerationActive,
					image_generation_options: imageOptionsSent,
					code_interpreter:
						$config?.features?.enable_code_interpreter &&
						($user?.role === 'admin' || $user?.permissions?.features?.code_interpreter)
							? codeInterpreterEnabled
							: false,
					web_search: requestedWebSearchMode !== 'off',
					web_search_mode: requestedWebSearchMode !== 'off' ? requestedWebSearchMode : undefined
				},
				variables: {
					...getPromptVariables(
						$user?.name,
						$settings?.userLocation
							? await getAndUpdateUserLocation(localStorage.token).catch((err) => {
									console.error(err);
									return undefined;
								})
							: undefined
					)
				},
				model_item: model,

				session_id: $socket?.id,
				// The chat this reply belongs to, fixed when sending started. $chatId
				// is whatever is on screen after the awaits above: switching chats in
				// that window used to run the reply against the other chat.
				chat_id: _chatId,
				id: responseMessageId,

				...(requestTitleGeneration
					? {
							background_tasks: imageGenerationActive
								? {
										title_generation: $settings?.title?.auto ?? true
									}
								: {
										title_generation: $settings?.title?.auto ?? true,
										...(isFirstUserTurn
											? {
													tags_generation: $settings?.autoTags ?? true,
													follow_up_generation: $settings?.autoFollowUps ?? true
												}
											: {})
									}
						}
					: !$temporaryChatEnabled &&
					  !imageGenerationActive &&
					  ($settings?.autoFollowUps ?? true)
						? {
								background_tasks: {
									follow_up_generation: true
								}
							}
						: {}),

				...(stream && shouldIncludeUsageStreamOption(model)
					? {
							stream_options: {
								include_usage: true
							}
						}
					: {})
			},
			`${WEBUI_BASE_URL}/api`
		).catch(async (error) => {
			const resolutionDetail = getModelResolutionDetail(error);
			if (resolutionDetail) {
				await promptModelReselection({
					index: responseMessage.modelIdx ?? 0,
					rawModelId: resolutionDetail.requestedModelId || getModelRequestId(model),
					ambiguous: resolutionDetail.code === MODEL_CONNECTION_AMBIGUOUS_CODE
				});
				responseMessage.error = {
					type: 'model_resolution_error',
					content: resolutionDetail.message || `${error}`,
					detail: resolutionDetail
				};
				responseMessage.done = true;
				history.messages[responseMessageId] = responseMessage;
				history.currentId = responseMessageId;
				return null;
			}

			await handleOpenAIError(error, responseMessage);
			return null;
		}).finally(() => submittingReplyIds.delete(responseMessageId));

		if (res) {
			if (res.error) {
				await handleOpenAIError(res.error, responseMessage);
			} else if (
				res.task_id && $chatId === _chatId &&
				getHistoryMessage(responseMessageId) && getHistoryMessage(responseMessageId).done !== true
			) {
				taskIds = [...new Set([...(taskIds ?? []), res.task_id])];
				responseStops.register(responseMessageId, res.task_id);
				refreshHermesActivitySoon(1200);
			}
		}

		await tick();
		scrollToBottom();
	};

	const buildOpenAIErrorTitle = (family: string, status: number | null): string => {
		const statusValue = status ?? 'unknown';
		switch (family) {
			case 'request_incompatible':
				return status
					? $i18n.t('error.title.request_incompatible', { status: statusValue })
					: $i18n.t('error.title.request_incompatible_no_status');
			case 'auth_error':
				return status
					? $i18n.t('error.title.auth_error', { status: statusValue })
					: $i18n.t('error.title.auth_error_no_status');
			case 'model_not_found':
				return status
					? $i18n.t('error.title.model_not_found', { status: statusValue })
					: $i18n.t('error.title.model_not_found_no_status');
			case 'rate_limited':
				return status
					? $i18n.t('error.title.rate_limited', { status: statusValue })
					: $i18n.t('error.title.rate_limited_no_status');
			case 'timeout':
				return status
					? $i18n.t('error.title.timeout', { status: statusValue })
					: $i18n.t('error.title.timeout_no_status');
			case 'cloudflare_timeout':
				return status
					? $i18n.t('error.title.cloudflare_timeout', { status: statusValue })
					: $i18n.t('error.title.cloudflare_timeout_no_status');
			case 'upstream_response_lost':
				return status
					? $i18n.t('error.title.upstream_response_lost', { status: statusValue })
					: $i18n.t('error.title.upstream_response_lost_no_status');
			default:
				return status
					? $i18n.t('error.title.upstream_service_error', { status: statusValue })
					: $i18n.t('error.title.upstream_service_error_no_status');
		}
	};

	const buildOpenAIErrorBody = (
		family: string,
		evidence: { interface?: string; host?: string; parameter?: string; code?: string }
	): string => {
		const lines = [$i18n.t(`error.body.${family}`)];
		if (evidence.interface) {
			lines.push($i18n.t('error.evidence.interface', { value: evidence.interface }));
		}
		if (evidence.parameter) {
			lines.push($i18n.t('error.evidence.parameter', { value: evidence.parameter }));
		} else if (evidence.code) {
			lines.push($i18n.t('error.evidence.code', { value: evidence.code }));
		}
		if (evidence.host && lines.length < 3) {
			lines.push($i18n.t('error.evidence.host', { value: evidence.host }));
		}
		return lines.filter(Boolean).join('\n');
	};

	const buildLocalizedOpenAIError = (errorMessage: string) => {
		const message = `${errorMessage ?? ''}`.trim();
		if (!message) {
			return null;
		}

		const status = extractOpenAIErrorStatus(message);
		const family = inferOpenAIErrorFamily(status, message);
		const evidence = extractOpenAIErrorEvidence(message);
		const title = buildOpenAIErrorTitle(family, status);
		const body = buildOpenAIErrorBody(family, evidence);

		return {
			type: 'api_error',
			family,
			status,
			title,
			body,
			content: title,
			reasons: buildOpenAIErrorReasons(family, status),
			suggestion: buildOpenAIErrorSuggestion(family, status),
			raw_message: message,
			evidence
		};
	};

	const handleOpenAIError = async (error, responseMessage) => {
		let innerError;

		if (error) {
			innerError = error;
		}

		console.error(innerError);

		if (
			innerError &&
			typeof innerError === 'object' &&
			innerError.type === 'api_error' &&
			('title' in innerError || 'content' in innerError)
		) {
			// shown as the card under the reply; a toast too only said it twice
			responseMessage.error = innerError;
			responseMessage.done = true;

			if (responseMessage.statusHistory) {
				responseMessage.statusHistory = responseMessage.statusHistory.filter(
					(status) => status.action !== 'knowledge_search'
				);
			}

			history.messages[responseMessage.id] = responseMessage;
			return;
		}

		if (isNetworkFailure(innerError)) {
			// The request never reached the server (offline, server restarting): say
			// so rather than describing an upstream failure.
			// The card under the reply says it (with 重试 beside it): no toast on top of it covering
			// the box, and no browser English ("Failed to fetch", "Load failed") in the words.
			responseMessage.error = {
				type: 'network',
				title: $i18n.t('网络中断了，回复没有送达。请检查网络后点「重试」。'),
				raw_message: `${innerError?.message ?? ''}`
			};
		} else {
			const errorMessage = extractOpenAIErrorMessage(innerError);
			const localizedError = buildLocalizedOpenAIError(errorMessage);

			if (localizedError) {
				responseMessage.error = localizedError;
			} else {
				if (errorMessage) {
					toast.error(errorMessage);
				}

				responseMessage.error = {
					content: $i18n.t(`Uh-oh! There was an issue with the response.`) + '\n' + errorMessage
				};
			}
		}

		responseMessage.done = true;

		if (responseMessage.statusHistory) {
			responseMessage.statusHistory = responseMessage.statusHistory.filter(
				(status) => status.action !== 'knowledge_search'
			);
		}

		history.messages[responseMessage.id] = responseMessage;
	};

	const stopResponse = async () => {
		flushHistoryCommits();
		const finished = await responseStops.stop();
		if (autoScroll) scrollToBottom();
		return finished;
	};

	const submitMessage = async (parentId, prompt) => {
		let userPrompt = prompt;
		let userMessageId = uuidv4();

		const sentHermesOptions = takeHermesOptionsForMessage(userPrompt, parentId);
		let userMessage = {
			id: userMessageId,
			parentId: parentId,
			childrenIds: [],
			role: 'user',
			content: userPrompt,
			models: selectedModels,
			...(sentHermesOptions ? { hermesOptions: sentHermesOptions } : {})
		};

		if (parentId !== null) {
			history.messages[parentId].childrenIds = [
				...history.messages[parentId].childrenIds,
				userMessageId
			];
		}

		history.messages[userMessageId] = userMessage;
		history.currentId = userMessageId;

		await tick();

		if (autoScroll) {
			scrollToBottom();
		}

		await sendPrompt(history, userPrompt, userMessageId);
	};

	// Regenerating a hermes reply runs the whole task again - every file it
	// writes, every push and restart. Ask first.
	const confirmHermesRerun = () =>
		new Promise<boolean>((resolve) => {
			eventConfirmationTitle = $i18n.t('Run the Hermes task again?');
			eventConfirmationMessage = $i18n.t(
				'Hermes will redo the whole task from the start, including writing files, pushing and restarting services. Continue?'
			);
			eventConfirmationInput = false;
			eventCallback = (answer: unknown) => resolve(Boolean(answer));
			showEventConfirmation = true;
		});

	const regenerateResponse = async (
		message,
		options: {
			reasoningEffort?: string;
			webSearch?: boolean;
			instruction?: string;
			// Answer again with this model instead (the menu's "用 X 重答"); the
			// model picker keeps its selection for the next message.
			modelId?: string;
			// A failed image edit drawn again from the prompt alone.
			withoutImageReferences?: boolean;
			// A failed Hermes reply answered again with another of hermes' models
			// (「换模型重试」); the composer keeps it for the chat's next messages.
			hermesModel?: { model: string; provider: string };
		} = {}
	) => {
		// A reply that failed before running anything has nothing to redo.
		const failedBeforeWork =
			Boolean(message?.error) && !`${message?.content ?? ''}`.includes('type="tool_calls"');
		if (
			isHermesAgentModelId(options.modelId ?? message?.model, $config?.hermes_agent_model_ids) &&
			!failedBeforeWork &&
			!(await confirmHermesRerun())
		) {
			return;
		}
		if (history.currentId) {
			let userMessage = history.messages[message.parentId];
			let userPrompt = userMessage.content;

			// An earlier reply answered again while the latest one still runs:
			// that one is on the branch being left, stop it (as editing does).
			// A reply of the same turn (another model's) keeps running.
			const latest = history.messages[history.currentId];
			if (
				latest?.role === 'assistant' &&
				latest.parentId !== message.parentId &&
				latest.done !== true
			) {
				if (!(await stopResponse())) return;
			}

			if (autoScroll) {
				scrollToBottom();
			}

			// Temporarily override params if options provided
			const origReasoningEffort = reasoningEffort;
			const origWebSearchMode = webSearchMode;
			if (options.reasoningEffort) reasoningEffort = options.reasoningEffort;
			if (options.webSearch) {
				webSearchMode =
					normalizeWebSearchMode(webSearchMode, 'off') !== 'off'
						? normalizeWebSearchMode(webSearchMode, 'off')
						: getPreferredDefaultWebSearchMode();
			}
			if (options.instruction) _pendingInstruction = options.instruction;
			if (options.withoutImageReferences) _pendingImageSourceScope = 'none';
			if (options.hermesModel) {
				_pendingHermesModel = { ...options.hermesModel };
				hermesOptions = { ...hermesOptions, ...options.hermesModel };
			}

			try {
				if (options.modelId) {
					await sendPrompt(history, userPrompt, userMessage.id, {
						modelId: options.modelId,
						modelIdx: message.modelIdx ?? 0
					});
				} else if (message?.liveVoice === true) {
					// 实时语音的回复没法再「用 Gemini Live 打字重答」：用对话当前选中的模型重答这一问。
					const currentModelId =
						atSelectedModel !== undefined
							? getModelSelectionId(atSelectedModel)
							: (selectedModels ?? []).map((modelId) => `${modelId ?? ''}`.trim()).find(Boolean);
					if (!currentModelId) {
						toast.error('先在上方选一个模型，再重新生成这条实时语音的回复');
						return;
					}
					await sendPrompt(history, userPrompt, userMessage.id, {
						modelId: currentModelId,
						modelIdx: 0
					});
				} else if (message?.discussion?.enabled === true) {
					const currentModelIds =
						atSelectedModel !== undefined
							? [getModelSelectionId(atSelectedModel)].filter(Boolean)
							: (selectedModels ?? []).map((modelId) => `${modelId ?? ''}`.trim()).filter(Boolean);

					if (currentModelIds.length === 1) {
						await sendPrompt(history, userPrompt, userMessage.id, {
							modelId: currentModelIds[0],
							modelIdx: 0
						});
					} else {
						await sendPrompt(history, userPrompt, userMessage.id);
					}
				} else if ((userMessage?.models ?? [...selectedModels]).length == 1) {
					await sendPrompt(history, userPrompt, userMessage.id);
				} else {
					await sendPrompt(history, userPrompt, userMessage.id, {
						modelId: message.model,
						modelIdx: message.modelIdx
					});
				}
			} finally {
				reasoningEffort = origReasoningEffort;
				webSearchMode = origWebSearchMode;
				_pendingInstruction = null;
				_pendingImageSourceScope = null;
				_pendingHermesModel = null;
			}
		}
	};

	const continueResponse = async () => {
		const _chatId = $chatId;

		if (history.currentId && history.messages[history.currentId]?.liveVoice === true) {
			toast.info('实时语音的回复不能接着写，可以直接打字追问');
			return;
		}
		if (history.currentId && history.messages[history.currentId].done == true) {
			const responseMessage = history.messages[history.currentId];
			const responseModelIndex = getMessageModelIndex(responseMessage);
			responseMessage.done = false;
			await tick();

			const requestedModelId = `${responseMessage?.model ?? ''}`.trim();
			const resolution = resolveMessageModelForAction(responseMessage, responseModelIndex);
			if (isBlockingModelResolution(resolution) || resolution.status !== 'resolved') {
				await promptModelResolution(resolution, responseModelIndex);
				responseMessage.done = true;
				history.messages[history.currentId] = responseMessage;
				return;
			}

			const model = getModelById(resolution.value);

			if (model) {
				responseMessage.model = getModelRequestId(model);
				const modelRef = getModelRef(model);
				if (modelRef) {
					responseMessage.model_ref = modelRef;
				}
				history.messages[history.currentId] = responseMessage;
				await sendPromptSocket(history, model, responseMessage.id, _chatId);
				return;
			}

			responseMessage.done = true;
			history.messages[history.currentId] = responseMessage;
			await promptModelReselection({
				index: responseModelIndex,
				rawModelId: requestedModelId,
				ambiguous: false
			});
		}
	};

	const mergeResponses = async (messageId, responses, _chatId) => {
		const message = history.messages[messageId];
		const mergedResponse = {
			status: true,
			content: ''
		};
		message.merged = mergedResponse;
		history.messages[messageId] = message;

		try {
			const [res, controller] = await generateMoACompletion(
				localStorage.token,
				message.model,
				history.messages[message.parentId].content,
				responses
			);

			if (res && res.ok && res.body) {
				const textStream = await createOpenAITextStream(res.body, $settings.splitLargeChunks);
				for await (const update of textStream) {
					const { value, image, done, sources, error, usage, status } = update;
					if (error || done) {
						break;
					}

					if (status) {
						message.statusHistory = [...(message.statusHistory ?? []), status];
						history.messages[messageId] = message;
						if (shouldAutoScrollOnStreaming()) {
							scrollToBottom();
						}
						continue;
					}

					const appendValue = image?.markdown ?? value;
					if (!appendValue) {
						continue;
					}
					if (mergedResponse.content == '' && appendValue == '\n') {
						continue;
					} else {
						mergedResponse.content += appendValue;
						history.messages[messageId] = message;
					}

					if (shouldAutoScrollOnStreaming()) {
						scrollToBottom();
					}
				}

				await saveChatHandler(_chatId, history);
			} else {
				console.error(res);
			}
		} catch (e) {
			console.error(e);
		}
	};

	const initChatHandler = async (history) => {
		let _chatId = $chatId;

		if (!$temporaryChatEnabled) {
			chat = await createNewChat(localStorage.token, {
				id: _chatId,
				title: $i18n.t('New Chat'),
				system: $settings.system ?? undefined,
				tags: [],
				timestamp: Date.now(),
				...buildPersistedChatData(history)
			}, (pendingFolder as { id: string } | null)?.id ?? null, $selectedAssistantScene?.id ?? null, true);
			pendingFolder = null;

			_chatId = chat.id;
			persistedChatSnapshot = structuredClone(chat.chat);
			// Created with the current composer state; no separate save needed.
			composerStatePersister.markPersisted(_chatId, buildComposerStatePayload());
			initializedChatId = _chatId;
			await chatId.set(_chatId);
			migrateChatSessionState('', _chatId);

			await chats.set(await getChatList(localStorage.token, $currentChatPage));
			currentChatPage.set(1);

			// 浅路由同步,理由同 initNewChat 中的两处:
			// 之前用 window.history.replaceState 会导致地址栏与 SvelteKit 内部 $page.url 脱节,
			// 后续点侧边栏第一个对话时 URL 变了但 SvelteKit 认为已在该路由而不重渲染(无 Console 报错)。
			replaceState(`/c/${_chatId}`, $page.state);
		} else {
			_chatId = 'local';
			initializedChatId = 'local';
			await chatId.set('local');
			migrateChatSessionState('', _chatId);
		}
		await tick();

		return _chatId;
	};

	const saveChatHandler = async (
		_chatId,
		historyState,
		options: { selectionThreads?: PersistedSelectionThreads; messages?: any[] } = {}
	) => {
		if ($chatId == _chatId) {
			if (!$temporaryChatEnabled) {
				const saveLoadToken = activeChatLoadToken;
				const baseChat = persistedChatSnapshot ? structuredClone(persistedChatSnapshot) : undefined;
				pendingHistorySaves++;
				chatSyncRevision++;
				try {
					const persistedSelectionThreads = options.selectionThreads ?? selectionThreads;
					const { history: normalizedHistory, changed } =
						await normalizeHistoryForPersistence(historyState);
					if ($chatId !== _chatId || activeChatLoadToken !== saveLoadToken) return;
					const persistedMessages =
						options.messages && !changed
							? options.messages
							: createMessagesList(normalizedHistory, normalizedHistory.currentId);

					if (changed && history === historyState) {
						history = normalizedHistory;
					}

					const payload = structuredClone(
						buildPersistedChatData(normalizedHistory, persistedMessages, persistedSelectionThreads)
					);

					pendingChatSave = pendingChatSave
						.catch(() => undefined)
						.then(async () => {
							const savedChat = await updateChatById(localStorage.token, _chatId, payload, baseChat);
							if ($chatId !== _chatId || activeChatLoadToken !== saveLoadToken) return;
							chat = savedChat;
							if (savedChat?.chat?.history) {
								clearResponseAnimationControllers();
								history = reconcileChatHistory(
									history, savedChat.chat.history, payload.history,
									baseChat?.history, mergeMessageFiles
								);
								persistedChatSnapshot = {
									...structuredClone(savedChat.chat),
									...payload,
									history: structuredClone(savedChat.chat.history)
								};
							}
							currentChatPage.set(1);
							await chats.set(await getChatList(localStorage.token, $currentChatPage));
						});

					await pendingChatSave;
				} finally {
					pendingHistorySaves--;
					chatSyncRevision++;
					liveChatSync.request();
				}
			}
		}
	};

	const persistChatFilesChange = async (event: CustomEvent<{ files?: any[] }> | null = null) => {
		if (Array.isArray(event?.detail?.files)) {
			chatFiles = event.detail.files;
		}

		if ($temporaryChatEnabled || !$chatId || $chatId === 'local') {
			return;
		}

		await tick();
		await saveChatHandler($chatId, history);
	};
</script>

<svelte:head>
	<title>
		{TAB_ACTIVITY_TITLE_PREFIX[$tabActivity]}{$settings?.showChatTitleInTab !== false && $chatTitle
			? `${$chatTitle.length > 30 ? `${$chatTitle.slice(0, 30)}...` : $chatTitle} | ${$WEBUI_NAME}`
			: `${$WEBUI_NAME}`}
	</title>
</svelte:head>

<audio id="audioElement" src="" style="display: none;" />

<HermesApprovalDialog
	bind:show={showHermesApproval}
	request={hermesApprovalRequest}
	on:choose={(e) => {
		const answer = hermesApprovalCallback;
		hermesApprovalCallback = null;
		hermesApprovalRequest = null;
		if (answer) {
			answer(e.detail);
		}
	}}
/>

<EventConfirmDialog
	bind:show={showEventConfirmation}
	title={eventConfirmationTitle}
	message={eventConfirmationMessage}
	input={eventConfirmationInput}
	inputPlaceholder={eventConfirmationInputPlaceholder}
	inputValue={eventConfirmationInputValue}
	on:confirm={(e) => {
		if (e.detail) {
			eventCallback(e.detail);
		} else {
			eventCallback(true);
		}
	}}
	on:cancel={() => {
		eventCallback(false);
	}}
/>

<div class="h-screen max-h-[100dvh] w-full max-w-full flex flex-col relative" id="chat-container">
	{#if !loading}
		{#if $settings?.backgroundImageUrl ?? null}
			<div
				class="absolute top-0 left-0 w-full h-full z-0"
				style="background-image: url('{$settings.backgroundImageUrl}'); background-size: cover; background-position: center;"
			/>
			<div
				class="absolute top-0 left-0 w-full h-full bg-linear-to-t from-white/20 to-white/60 dark:from-gray-900/40 dark:to-gray-900/60 backdrop-blur-[2px] z-0"
			/>
		{:else}
			<div
				class="absolute top-0 left-0 w-full h-full bg-linear-to-b from-primary-50/30 to-white/20 dark:from-primary-900/10 dark:to-gray-950/20 pointer-events-none z-0"
			/>
		{/if}

		<PaneGroup direction="horizontal" class="w-full h-full">
			<Pane
				defaultSize={50}
				class="h-full flex relative max-w-full min-w-0 flex-col overflow-hidden"
			>
				<Navbar
					bind:this={navbarElement}
					chat={{
						id: $chatId,
						chat: {
							title: $chatTitle,
							models: selectedModels,
							system: $settings.system ?? undefined,
							params: params,
							assistant: activeAssistant ?? undefined,
							history: history,
							timestamp: Date.now()
						}
					}}
					{history}
					title={$chatTitle}
					bind:selectedModels
					bind:multiModelDiscussionEnabled
					maxDiscussionModels={MULTI_MODEL_DISCUSSION_MAX_MODELS}
					onDiscuss={handOffToDiscussion}
					shareEnabled={!!history.currentId}
				/>

				{#if showDirectoryBar}
					<!-- Navbar overlaps its next sibling by 2rem. Put the clearance before
					     the directory control instead of inside the messages below it. -->
					<div class="mt-8 flex shrink-0 items-start justify-end gap-2 px-3 text-xs text-gray-500">
						{#key $chatId}
							<ConversationDirectory {history} chatId={$chatId} />
						{/key}
					</div>
				{/if}
				<!-- min-h-0: never grow past the pane (which clips), so a tall landing page scrolls. -->
				<div class="flex flex-col flex-auto z-10 w-full min-w-0 min-h-0 @container">
					{#if ($settings?.landingPageMode === 'chat' && !$selectedAssistantScene) || hasMessages}
						<div
							class=" pb-2.5 flex flex-col justify-between w-full flex-auto overflow-auto h-0 max-w-full z-10 scrollbar-hidden"
							id="messages-container"
							bind:this={messagesContainerElement}
							on:wheel|passive={handleMessageOutlineWheel}
							on:touchmove|passive={handleMessageOutlineTouchMove}
							on:pointerdown={handleMessageOutlinePointerDown}
							on:scroll={handleMessagesScroll}
						>
							<div class=" h-full w-full flex flex-col">
								<Messages
									className={showDirectoryBar ? 'h-full flex' : 'h-full flex pt-8'}
									chatId={$chatId}
									bind:history
									bind:autoScroll
									bind:prompt
									{selectedModels}
									{atSelectedModel}
									{sendPrompt}
									{submitMessage}
									{stopResponse}
									{continueResponse}
									{regenerateResponse}
									{mergeResponses}
									{chatActionHandler}
									{addMessages}
									onBranchMessage={branchMessageToCurrentChat}
									{branchingMessageId}
									branchSupported={Boolean($chatId && $chatId !== 'local' && !$temporaryChatEnabled)}
									initialMessagesCount={chatIdProp ? 6 : 20}
									messagesLoadStep={chatIdProp ? 6 : 20}
									deferOffscreenRendering={Boolean(chatIdProp)}
									{revealMessageId}
									bottomPadding={files.length > 0}
								/>
								<div bind:this={scrollSentinel} class="h-px w-full shrink-0" />
							</div>
						</div>

						<!-- Clear of the iPhone home indicator when the page runs edge to edge. -->
						<div class="pb-[max(1rem,env(safe-area-inset-bottom))]">
							<BackgroundRunnerBanner />
							<AssistantVersionNotice chatId={$chatId} />
							<ContextHandoffNotice
								chatId={$chatId}
								usage={contextUsage}
								{handingOff}
								onHandoff={continueInNewChat}
							/>
							<StopConfirmNotice notice={stopNotice} onRetry={stopResponse} />
							<MessageQueue
								queue={currentChatQueue}
								onEdit={editQueuedMessage}
								onRetry={retryQueuedMessage}
								onDelete={(id) => {
									messageQueue = messageQueue.filter((m) => m.id !== id || m.state === 'sending');
								}}
								onClearAll={() => {
									messageQueue = messageQueue.filter(
										(item) => item.chatId !== ($chatId || '') || item.state === 'sending'
									);
								}}
							/>

							{#if discussionRoomId && $chatId}
								{#key history.currentId}
									<DiscussionFollowup roomId={discussionRoomId} originId={$chatId}
										canUseHermes={!!followupHermes} prepare={prepareDiscussionExecution} />
								{/key}
							{/if}

							<MessageInput
								{history}
								{taskIds}
								{selectedModels}
								bind:files
								bind:prompt
								bind:autoScroll
								bind:selectedToolIds
								bind:toolSelectionTouched
								bind:selectedSkillIds
								bind:skillSelectionTouched
								bind:imageGenerationEnabled
								bind:imageGenerationOptions
								bind:rememberedImageConfig
								bind:codeInterpreterEnabled
								bind:webSearchMode
								{webSearchModeSource}
								bind:atSelectedModel
								bind:reasoningEffort
								bind:maxThinkingTokens
								{activeAssistant}
								onActivateAssistant={activateAssistant}
								onDeactivateAssistant={deactivateAssistant}
								imageGenerationReferenceFiles={activeImageGenerationReferenceFiles}
								onCancelImageGenerationReference={dismissImageGenerationReference}
								toolServers={$toolServers}
								transparentBackground={$settings?.backgroundImageUrl ?? false}
								{stopResponse}
								{createMessagePair}
								steerable={hermesRunActive}
								awaitingApproval={hermesRunAwaitingApproval}
								{showHermesOptions}
								bind:hermesOptions
								{modeBlockedReason}
								{hermesContinuation}
								cloudDraft={cloudDraftOffer}
								{cloudDraftDeviceId}
								cloudDraftHasLocal={Boolean(prompt.trim() || files.length > 0)}
								onApplyCloudDraft={applyCloudDraftRow}
								onDismissCloudDraft={(row) => cloudDraft.dismiss(row)}
								{promptToInsert}
								onPromptInserted={() => {
									promptToInsert = null;
								}}
								stopConfirmAfterSeconds={hermesRunActive ? 30 : null}
								runStartedAt={history?.currentId
									? (history.messages?.[history.currentId]?.timestamp ?? null)
									: null}
								{contextUsage}
								{canHandoff}
								{handingOff}
								onHandoff={continueInNewChat}
								onChange={handleMessageInputChange}
								on:upload={async (e) => {
									const { type, data } = e.detail;

									if (type === 'web') {
										await uploadWeb(data);
									} else if (type === 'youtube') {
										await uploadYoutubeTranscription(data);
									} else if (type === 'google-drive') {
										await uploadGoogleDriveFile(data);
									}
								}}
								on:submit={async (e) => {
									if (e.detail || files.length > 0 || activeImageGenerationReferenceFiles.length > 0) {
										await tick();
										submitPrompt(
											($settings?.richTextInput ?? true)
												? e.detail.replaceAll('\n\n', '\n')
												: e.detail
										);
									}
								}}
							/>

							<div
								class="absolute bottom-1 text-xs text-gray-500 text-center line-clamp-1 right-0 left-0"
							>
								<!-- {$i18n.t('LLMs can make mistakes. Verify important information.')} -->
							</div>
						</div>
					{:else}
						<div
							class="relative overflow-auto w-full h-full flex items-center {showDirectoryBar
								? ''
								: 'pt-8'}"
						>
							{#if pendingFolder}
								<div
									class="absolute inset-x-0 {showDirectoryBar
										? 'top-3'
										: 'top-11'} z-20 flex justify-center px-4"
								>
									<div
										class="flex max-w-full items-center gap-1.5 rounded-full border border-gray-200/70 bg-white/90 py-1 pl-3 pr-1 text-xs text-gray-600 shadow-sm dark:border-gray-700/50 dark:bg-gray-900/90 dark:text-gray-300"
									>
										<span class="truncate">
											{$i18n.t('New chat in project {{name}}', { name: pendingFolder.name })}
										</span>
										<button
											type="button"
											class="shrink-0 rounded-full px-1.5 py-0.5 hover:bg-gray-100 dark:hover:bg-gray-800"
											aria-label={$i18n.t('Do not file it in the project')}
											on:click={() => (pendingFolder = null)}
										>
											✕
										</button>
									</div>
								</div>
							{/if}
							<Placeholder
								{history}
								{selectedModels}
								bind:files
								bind:prompt
								bind:autoScroll
								bind:selectedToolIds
								bind:toolSelectionTouched
								bind:selectedSkillIds
								bind:skillSelectionTouched
								bind:imageGenerationEnabled
								bind:imageGenerationOptions
								bind:rememberedImageConfig
								bind:codeInterpreterEnabled
								bind:webSearchMode
								{webSearchModeSource}
								bind:atSelectedModel
								bind:reasoningEffort
								bind:maxThinkingTokens
								{showHermesOptions}
								bind:hermesOptions
								{modeBlockedReason}
								{activeAssistant}
								cloudDraft={cloudDraftOffer}
								{cloudDraftDeviceId}
								cloudDraftHasLocal={Boolean(prompt.trim() || files.length > 0)}
								onApplyCloudDraft={applyCloudDraftRow}
								onDismissCloudDraft={(row) => cloudDraft.dismiss(row)}
								{promptToInsert}
								onPromptInserted={() => {
									promptToInsert = null;
								}}
								onSelectModel={(selectionId) => (selectedModels = [selectionId])}
								onActivateAssistant={activateAssistant}
								onDeactivateAssistant={deactivateAssistant}
								transparentBackground={$settings?.backgroundImageUrl ?? false}
								toolServers={$toolServers}
								{stopResponse}
								{createMessagePair}
								onChange={handleMessageInputChange}
								on:upload={async (e) => {
									const { type, data } = e.detail;

									if (type === 'web') {
										await uploadWeb(data);
									} else if (type === 'youtube') {
										await uploadYoutubeTranscription(data);
									}
								}}
								on:submit={async (e) => {
									if (e.detail || files.length > 0) {
										await tick();
										submitPrompt(
											($settings?.richTextInput ?? true)
												? e.detail.replaceAll('\n\n', '\n')
												: e.detail
										);
									}
								}}
							/>
						</div>
					{/if}
				</div>
			</Pane>

			<ChatControls
				bind:this={controlPaneComponent}
				bind:history
				bind:chatFiles
				bind:params
				bind:files
				bind:pane={controlPane}
				chatId={$chatId}
				modelId={selectedModelIds?.at(0) ?? null}
				models={selectedModelIds.reduce((a, e, i, arr) => {
					const model = getModelById(e);
					if (model) {
						return [...a, model];
					}
					return a;
				}, [])}
				{submitPrompt}
				{stopResponse}
				{showMessage}
				{eventTarget}
				{imageGenerationEnabled}
				{currentValvesContext}
				on:chatFilesChange={persistChatFilesChange}
			/>
		</PaneGroup>
	{:else if loading}
		<div class=" flex items-center justify-center h-full w-full">
			<div class="m-auto">
				<Spinner />
			</div>
		</div>
	{/if}
</div>

{#if $showLiveVoice}
	<LiveVoice
		getContext={liveVoiceContext}
		onEnsureChat={ensureLiveChat}
		onTurn={appendLiveTurn}
		onClose={() => showLiveVoice.set(false)}
	/>
{/if}
