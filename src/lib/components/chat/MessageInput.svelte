<script lang="ts">
	import HermesRunOptions from './MessageInput/HermesRunOptions.svelte';
	import HermesQuickReplies from './MessageInput/HermesQuickReplies.svelte';
	import { parseWorkCommand } from '$lib/utils/work-command';
	import ModePicker from './MessageInput/ModePicker.svelte';
	import {
		EMPTY_HERMES_RUN_OPTIONS,
		RELEASE_INSTRUCTION,
		canAppendRelease,
		dispatchForModel,
		dispatchLabel,
		hermesQuickReplies,
		hermesReportLinks,
		hermesReviewReplies,
		hermesSuggestions,
		hermesQuestions,
		isModeDispatch,
		normalizeHermesRunOptions,
		type HermesContinuation,
		type HermesRunOptions as HermesRunOptionsValue
	} from '$lib/utils/hermes';
	import { clearSuggestionDraft } from '$lib/utils/suggestion-drafts';
	import type { SavedWork } from '$lib/apis/personal';
	import type { PromptAttachment, PromptRecord } from '$lib/apis/prompts';
	import { restoreFilesFromSaved } from '$lib/utils/chat-cloud-draft';
	import CloudDraftBanner from './CloudDraftBanner.svelte';
	import type { Writable } from 'svelte/store';
	import { toast } from 'svelte-sonner';
	import { v4 as uuidv4 } from 'uuid';
	import { isVideoFile, videoContactSheet } from '$lib/utils/video-contact-sheet';
	import { insertPromptBody } from '$lib/utils/hermes-commands';

	import { onMount, tick, getContext, createEventDispatcher, onDestroy, afterUpdate } from 'svelte';
	const dispatch = createEventDispatcher();

	import {
		type Model,
		mobile,
		settings,
		showSidebar,
		models,
		config,
		chatId,
		showCallOverlay,
		showLiveVoice,
		tools,
		user as _user,
		showControls,
		runnerSideChat,
		TTSWorker
	} from '$lib/stores';

	import {
		convertHeicToJpeg,
		createMessagesList,
		extractInputVariables,
		extractCurlyBraceWords,
		getAge,
		getCurrentDateTime,
		getFormattedDate,
		getFormattedTime,
		getUserPosition,
		getUserTimezone,
		getWeekday,
		isAnimatedImage,
		isHeicFile
	} from '$lib/utils';
	import { compressImageForUpload, imageCompressionPlan } from '$lib/utils/image-compression';
	import {
		getFileUploadDiagnostic,
		getLocalizedFileUploadDiagnostic,
		localizeFileUploadError
	} from '$lib/utils/file-upload-errors';
	import { findModelByIdentity, getModelSelectionId } from '$lib/utils/model-identity';
	import { appendTranscript } from '$lib/utils/speech-text';
	import { isUploadCancelled, uploadFileReliably } from '$lib/utils/reliable-upload';
	import { generateAutoCompletion } from '$lib/apis';
	import { deleteFileById } from '$lib/apis/files';
	import { getSessionUser } from '$lib/apis/auths';

	import { WEBUI_BASE_URL, WEBUI_API_BASE_URL, PASTED_TEXT_CHARACTER_LIMIT } from '$lib/constants';

	import InputMenu from './MessageInput/InputMenu.svelte';
	import VoiceRecording from './MessageInput/VoiceRecording.svelte';
	import { lazy } from '$lib/utils/lazy-load';
	import FilesOverlay from './MessageInput/FilesOverlay.svelte';
	import Commands from './MessageInput/Commands.svelte';
	import QuickCommands from './MessageInput/QuickCommands.svelte';
	import InputVariablesModal from './MessageInput/InputVariablesModal.svelte';
	import SendMenu from './MessageInput/SendMenu.svelte';
	import CommandSuggestionList from './MessageInput/CommandSuggestionList.svelte';
	import ImageGenerationPanel from './MessageInput/ImageGenerationPanel.svelte';
	import type { ImageTemplateConfig } from '$lib/utils/image-templates';

	import { getSuggestionRenderer } from '../common/RichTextInput/suggestions';
	import Tooltip from '../common/Tooltip.svelte';
	import ContextUsageRing from './MessageInput/ContextUsageRing.svelte';
	import { CONTEXT_WARN_RATIO, type ContextUsage } from '$lib/utils/context-usage';
	import FileItem from '../common/FileItem.svelte';
	import Image from '../common/Image.svelte';
	import UploadProgress from '../common/UploadProgress.svelte';
	import ModelIcon from '../common/ModelIcon.svelte';
	import { getModelChatDisplayName } from '$lib/utils/model-display';
	import { isDedicatedImageGenerationModel } from '$lib/utils/model-capabilities';
	import { isChatImageMode } from '$lib/utils/chat-image-mode';
	import type { ChatAssistantSnapshot } from '$lib/utils/chat-assistants';
	import {
		isWebSearchEnabled,
		normalizeWebSearchMode,
		type WebSearchMode,
		type WebSearchModeSource
	} from '$lib/utils/web-search-mode';
	import {
		buildWebSearchModeOptions,
		getSmartWebSearchRouteLabel
	} from '$lib/utils/native-web-search';
	import { translateWithDefault } from '$lib/i18n';
	import { saveUserSettingsPatch } from '$lib/utils/user-settings';

	import XMark from '../icons/XMark.svelte';
	import Mic from '../icons/Mic.svelte';
	import ArrowPath from '../icons/ArrowPath.svelte';
	import Headphone from '../icons/Headphone.svelte';
	import GlobeAlt from '../icons/GlobeAlt.svelte';
	import CommandLine from '../icons/CommandLine.svelte';
	import { KokoroWorker } from '$lib/workers/KokoroWorker';
	import ToolServersModal from './ToolServersModal.svelte';
	import Wrench from '../icons/Wrench.svelte';
	import Sparkles from '../icons/Sparkles.svelte';
	import { AudioLines, Image as ImageIcon } from 'lucide-svelte';
	import { primeLiveAudioContext } from '$lib/utils/live-voice/session';

	const i18n: Writable<any> = getContext('i18n');

	export let transparentBackground = false;
	// The new-chat page has no messages to line up with: no avatar gutter on the left.
	export let centered = false;

	export let onChange: Function = () => {};
	export let createMessagePair: Function;
	export let stopResponse: Function;
	// The reply on screen is a hermes run: Enter/send injects guidance into it
	// instead of queueing a new turn, and the placeholder says so.
	export let steerable = false;
	export let showHermesOptions = false;
	// 方式 (ModePicker) and, with Hermes, 谁来执行 (HermesRunOptions) share its `dispatch`.
	export let hermesOptions: HermesRunOptionsValue = { ...EMPTY_HERMES_RUN_OPTIONS };
	/** Why no 方式 can be picked now (Chat.svelte: temporary chat, models side by side). */
	export let modeBlockedReason = '';
	export let cloudDraft: SavedWork | null = null;
	export let cloudDraftDeviceId = '';
	export let cloudDraftHasLocal = false;
	export let onApplyCloudDraft: ((row: SavedWork) => void) | null = null;
	export let onDismissCloudDraft: ((row: SavedWork) => void) | null = null;
	export let promptToInsert: { nonce: number; prompt: PromptRecord } | null = null;
	export let onPromptInserted: (() => void) | null = null;
	// The run whose report ends the chat: "直接" goes back to it ("接着上次").
	export let hermesContinuation: HermesContinuation | null = null;
	// A hermes run that has been going for a while is expensive to lose: the
	// first press (or Esc) arms the stop button, the second one stops.
	export let stopConfirmAfterSeconds: number | null = null;
	export let runStartedAt: number | null = null;
	// How full the chat's context is (null hides the ring) and 总结后在新对话继续.
	export let contextUsage: ContextUsage | null = null;
	export let canHandoff = false;
	export let handingOff = false;
	export let onHandoff: () => void = () => {};
	let stopArmed = false;
	let stopArmTimer: ReturnType<typeof setTimeout> | null = null;
	const requestStop = () => {
		const longRun =
			stopConfirmAfterSeconds !== null &&
			runStartedAt !== null &&
			Date.now() / 1000 - Number(runStartedAt) > stopConfirmAfterSeconds;
		if (longRun && !stopArmed) {
			stopArmed = true;
			if (stopArmTimer) clearTimeout(stopArmTimer);
			stopArmTimer = setTimeout(() => {
				stopArmed = false;
				stopArmTimer = null;
			}, 3000);
			return;
		}
		stopArmed = false;
		if (stopArmTimer) clearTimeout(stopArmTimer);
		stopArmTimer = null;
		stopResponse();
	};
	// That run is paused on a command approval dialog.
	export let awaitingApproval = false;

	export let autoScroll = false;

	export let atSelectedModel: Model | undefined = undefined;
	export let selectedModels: [''];
	export let activeAssistant: ChatAssistantSnapshot | null = null;
	export let onDeactivateAssistant: (() => void) | null = null;
	/** Puts a picked assistant's prompt on the chat (Chat.svelte's activateAssistant); the + menu
	 * offers 「选择助手」 only when it is given. */
	export let onActivateAssistant: ((assistant: ChatAssistantSnapshot) => void) | null = null;
	let showAssistantPicker = false;
	// The drive pickers (MSAL alone is about 1 MB) load when one is chosen in the + menu.
	const googleDrivePicker = lazy(
		() => import('$lib/utils/google-drive-picker').then((module) => ({ default: module })),
		{ feedback: true }
	);
	const oneDrivePicker = lazy(
		() => import('$lib/utils/onedrive-file-picker').then((module) => ({ default: module })),
		{ feedback: true }
	);
	// the picker carries the 1.6 MB template list: it loads when first opened
	const assistantPicker = lazy(() => import('./AssistantPickerModal.svelte'), { feedback: true });
	let AssistantPicker: any = assistantPicker.loaded;
	$: if (showAssistantPicker && !AssistantPicker) {
		void assistantPicker.load().then((component) => {
			if (component) AssistantPicker = component;
			else showAssistantPicker = false;
		});
	}

	let selectedModelIds = [];
	$: selectedModelIds =
		atSelectedModel !== undefined ? [getModelSelectionId(atSelectedModel)] : selectedModels;

	const shouldSkipTextEnhancements = () =>
		imageGenerationEnabled ||
		(selectedModelIds.length === 1 &&
			typeof selectedModelIds[0] === 'string' &&
			isDedicatedImageGenerationModel(selectedModelIds[0]));

	export let history;
	export let taskIds = null;

	export let prompt = '';
	export let files: any[] = [];
	export let imageGenerationReferenceFiles: any[] = [];
	export let onCancelImageGenerationReference: (() => void) | null = null;

	// See ImageGenerationPanel's rememberedConfig.
	export let rememberedImageConfig: ImageTemplateConfig | null = null;

	const isImageReferenceFile = (file: any) => {
		const type = `${file?.type ?? ''}`.trim().toLowerCase();
		return ['image', 'image_url', 'input_image', 'output_image'].includes(type);
	};

	export let toolServers = [];

	export let selectedToolIds = [];
	export let toolSelectionTouched = false;
	export let selectedSkillIds = [];
	export let skillSelectionTouched = false;
	const tr = (key: string, defaultValue: string, options: Record<string, any> = {}) =>
		translateWithDefault($i18n, key, defaultValue, options);

	export let imageGenerationEnabled = false;
	export let imageGenerationOptions: {
		size?: string | null;
		image_size?: string | null;
		aspect_ratio?: string | null;
		resolution?: string | null;
		n?: number | null;
		negative_prompt?: string | null;
		steps?: number | null;
		background?: string | null;
		image_route_mode?: string | null;
	} = {};
	export let webSearchMode: WebSearchMode = 'off';
	export let webSearchModeSource: WebSearchModeSource = 'default';
	export let codeInterpreterEnabled = false;

	export let reasoningEffort: string | null = null;
	export let maxThinkingTokens: number | null = null;

	$: onChange({
		prompt,
		files,
		selectedToolIds,
		toolSelectionTouched,
		selectedSkillIds,
		skillSelectionTouched,
		imageGenerationEnabled,
		imageGenerationOptions,
		webSearchMode,
		webSearchModeSource,
		webSearchModeTouched: webSearchModeSource === 'user',
		reasoningEffort,
		maxThinkingTokens
	});

	let suggestions = null;
	let command = '';
	let recording = false;
	let lastVoiceChatId = $chatId;
	$: if ($chatId !== lastVoiceChatId) {
		lastVoiceChatId = $chatId;
		if (recording) recording = false;
	}
	$: canUseSTT = !$_user || $_user.role === 'admin' || ($_user?.permissions?.chat?.stt ?? true);
	let showInputVariablesModal = false;
	let inputVariables = {};
	let inputVariableValues = {};
	$: hasActiveImageGenerationReference =
		imageGenerationReferenceFiles.length > 0 && files.length === 0;
	$: plannedGoal = parseWorkCommand(prompt)?.goal || (hermesOptions.dispatch==='team'? prompt.trim() : '');
	$: hasSubmittableContent =
		(prompt ?? '').trim() !== '' || files.length > 0 || hasActiveImageGenerationReference;
	$: isResponding =
		(taskIds && taskIds.length > 0) ||
		(history?.currentId && history.messages?.[history.currentId]?.done != true);
	// Attachments cannot go into a running task: with files the button queues
	// the message for after the reply, and says so.
	$: steerNow = steerable && files.length === 0 && !hasActiveImageGenerationReference;
	// Keep authorization out of the editor and all local/cloud drafts. It belongs
	// to one exact text and destination, and is consumed even if sending fails.
	let releaseFor: { text: string; target: string } | null = null;
	$: releaseTarget = showHermesOptions && selectedModelIds.length === 1 && selectedModelIds[0] &&
		!atSelectedModel && !imageGenerationEnabled && !isResponding && !steerNow &&
		!awaitingApproval && !isModeDispatch(hermesOptions.dispatch) && canAppendRelease(prompt)
		? JSON.stringify([$chatId, history?.currentId, selectedModelIds[0], hermesOptions.dispatch, hermesContinuation?.runId])
		: '';
	$: if (releaseFor && (releaseFor.text !== prompt || releaseFor.target !== releaseTarget)) {
		releaseFor = null;
	}

	function submitDraft() {
		const release = releaseFor && releaseFor.text === prompt && releaseFor.target === releaseTarget;
		releaseFor = null;
		dispatch(release ? 'submitRelease' : 'submit', prompt);
	}

	// One-tap replies under a runner's report (按推荐做 / 继续): only for an empty composer left on
	// "直接", so what is sent is the button's text and it goes back to that run.
	$: reportRun =
		showHermesOptions &&
		!hasSubmittableContent &&
		!isResponding &&
		!awaitingApproval &&
		!atSelectedModel &&
		!hermesOptions?.dispatch
			? hermesContinuation
			: null;
	$: quickReplies = hermesQuickReplies(reportRun, history);
	// Another model's opinion on the report, and the pages it says to open.
	$: reviewReplies = hermesReviewReplies(reportRun, history);
	$: reportLinks = hermesReportLinks(reportRun, history);
	// The report's own suggestion list, to pick from: in place of 按推荐做.
	$: runSuggestions =
		quickReplies.length > 0 ? hermesSuggestions(reportRun, history) : [];
	// What the run asked before it can go on, as choices: in place of both.
	$: runQuestions = hermesQuestions(reportRun, history);
	// What was picked in it is kept (suggestion-drafts.ts) until the reply stands in the chat under
	// the report: a send that stopped short (no model picked, …) loses nothing.
	let pickedReply: { run: string; report: string; had: number } | null = null;
	const repliesTo = (report: string) => history?.messages?.[report]?.childrenIds?.length ?? 0;
	const sendQuickReply = (text: string, picked: boolean) => {
		const report = history?.currentId ?? '';
		pickedReply =
			picked && reportRun ? { run: reportRun.runId, report, had: repliesTo(report) } : null;
		dispatch('submit', text);
	};
	$: if (history && pickedReply && repliesTo(pickedReply.report) > pickedReply.had) {
		clearSuggestionDraft(pickedReply.run);
		pickedReply = null;
	}
	// The input says how the next message will be answered when a 方式 is picked.
	const MODE_PLACEHOLDERS: Record<string, string> = {
		answer: '用精答回答：挑最合适的助手…',
		discuss: '让几个模型讨论这个问题…',
		team: '交给团队协作：拆任务、分工完成…',
		auto: '按问题自动选方式…'
	};
	$: effectivePlaceholder = awaitingApproval
		? $i18n.t('Task paused for approval · answer the dialog to continue')
		: steerable && isResponding
			? $i18n.t('Task running · what you type is injected as guidance')
			: isModeDispatch(hermesOptions?.dispatch)
				? MODE_PLACEHOLDERS[hermesOptions.dispatch]
				: showHermesOptions && hermesOptions?.dispatch && hermesOptions.dispatch !== 'hermes'
				? `将交给 ${dispatchLabel(hermesOptions.dispatch)} 执行…`
				: showHermesOptions && !hermesOptions?.dispatch && hermesContinuation
					? `将交回 ${hermesContinuation.runner} 上次的任务继续…`
				: placeholder
				? placeholder
				: $i18n.t('How can I help you today?');
	// Only what this message sends: an uploaded image or the kept reference to
	// the previous turn's image (a dismissed one is not sent).
	$: hasReferenceImageForImageGeneration =
		files.some(isImageReferenceFile) || imageGenerationReferenceFiles.some(isImageReferenceFile);
	let inputVariablesModalCallback = (_variableValues) => {};

	const replaceVariablesInPlainText = (variables: Record<string, any>) => {
		prompt = prompt.replace(/{{\s*([^|}]+)(?:\|[^}]*)?\s*}}/g, (match, varName) => {
			const trimmedVarName = varName.trim();
			return Object.prototype.hasOwnProperty.call(variables, trimmedVarName)
				? String(variables[trimmedVarName])
				: match;
		});
	};

	const inputVariableHandler = async (text: string): Promise<string> => {
		inputVariables = extractInputVariables(text);

		if (Object.keys(inputVariables).length === 0) {
			return text;
		}

		showInputVariablesModal = true;
		return await new Promise<string>((resolve) => {
			inputVariablesModalCallback = (variableValues) => {
				inputVariableValues = { ...inputVariableValues, ...variableValues };
				if (typeof chatInputElement?.replaceVariables === 'function') {
					chatInputElement.replaceVariables(inputVariableValues);
				} else {
					replaceVariablesInPlainText(inputVariableValues);
				}
				showInputVariablesModal = false;
				resolve(text);
			};
		});
	};

	const textVariableHandler = async (text: string) => {
		if (text.includes('{{CLIPBOARD}}')) {
			const clipboardText = await navigator.clipboard.readText().catch(() => {
				toast.error($i18n.t('Failed to read clipboard contents'));
				return '{{CLIPBOARD}}';
			});

			const clipboardItems = await navigator.clipboard.read().catch((error) => {
				console.error('Failed to read clipboard items:', error);
				return [];
			});

			for (const item of clipboardItems) {
				for (const type of item.types) {
					if (type.startsWith('image/')) {
						const blob = await item.getType(type);
						const file = new File([blob], `clipboard-image.${type.split('/')[1]}`, {
							type
						});
						await inputFilesHandler([file]);
					}
				}
			}

			text = text.replaceAll('{{CLIPBOARD}}', clipboardText.replaceAll('\r\n', '\n'));
		}

		if (text.includes('{{USER_LOCATION}}')) {
			let location;
			try {
				location = await getUserPosition();
			} catch {
				toast.error($i18n.t('Location access not allowed'));
				location = 'LOCATION_UNKNOWN';
			}
			text = text.replaceAll('{{USER_LOCATION}}', String(location));
		}

		const sessionUser = await getSessionUser(localStorage.token).catch(() => null);

		if (text.includes('{{USER_NAME}}')) {
			text = text.replaceAll('{{USER_NAME}}', sessionUser?.name || 'User');
		}

		if (text.includes('{{USER_EMAIL}}') && sessionUser?.email) {
			text = text.replaceAll('{{USER_EMAIL}}', sessionUser.email);
		}

		if (text.includes('{{USER_BIO}}') && sessionUser?.bio) {
			text = text.replaceAll('{{USER_BIO}}', sessionUser.bio);
		}

		if (text.includes('{{USER_GENDER}}') && sessionUser?.gender) {
			text = text.replaceAll('{{USER_GENDER}}', sessionUser.gender);
		}

		if (text.includes('{{USER_BIRTH_DATE}}') && sessionUser?.date_of_birth) {
			text = text.replaceAll('{{USER_BIRTH_DATE}}', sessionUser.date_of_birth);
		}

		if (text.includes('{{USER_AGE}}') && sessionUser?.date_of_birth) {
			text = text.replaceAll('{{USER_AGE}}', getAge(sessionUser.date_of_birth));
		}

		if (text.includes('{{USER_LANGUAGE}}')) {
			text = text.replaceAll('{{USER_LANGUAGE}}', localStorage.getItem('locale') || 'en-US');
		}

		if (text.includes('{{CURRENT_DATE}}')) {
			text = text.replaceAll('{{CURRENT_DATE}}', getFormattedDate());
		}

		if (text.includes('{{CURRENT_TIME}}')) {
			text = text.replaceAll('{{CURRENT_TIME}}', getFormattedTime());
		}

		if (text.includes('{{CURRENT_DATETIME}}')) {
			text = text.replaceAll('{{CURRENT_DATETIME}}', getCurrentDateTime());
		}

		if (text.includes('{{CURRENT_TIMEZONE}}')) {
			text = text.replaceAll('{{CURRENT_TIMEZONE}}', getUserTimezone());
		}

		if (text.includes('{{CURRENT_WEEKDAY}}')) {
			text = text.replaceAll('{{CURRENT_WEEKDAY}}', getWeekday());
		}

		return text;
	};

	$: normalizedWebSearchMode = normalizeWebSearchMode(webSearchMode, 'off');
	$: webSearchActive = isWebSearchEnabled(normalizedWebSearchMode);
	$: webSearchFeatureEnabled =
		Boolean($config?.features?.enable_halo_web_search ?? $config?.features?.enable_web_search) ||
		Boolean($config?.features?.enable_native_web_search);
	$: selectedModelLookupIds = selectedModelIds.filter(
		(id) => typeof id === 'string' && id.trim() !== ''
	);
	$: selectedModelObjects = selectedModelIds
		.map((id) =>
			atSelectedModel && getModelSelectionId(atSelectedModel) === id
				? atSelectedModel
				: findModelByIdentity($models, id)
		)
		.filter(Boolean);
	$: hasResolvedSelectedModels =
		selectedModelLookupIds.length === 0 ||
		selectedModelObjects.length === selectedModelLookupIds.length;
	$: primarySelectedModel =
		atSelectedModel ?? (selectedModelObjects.length === 1 ? selectedModelObjects[0] : null);
	$: atSelectedModelListItem = atSelectedModel
		? (findModelByIdentity($models, getModelSelectionId(atSelectedModel)) ?? atSelectedModel)
		: null;
	$: webSearchModeOptions = buildWebSearchModeOptions(
		(key, options) => $i18n.t(key, options),
		$config,
		hasResolvedSelectedModels ? selectedModelObjects : []
	);
	$: currentWebSearchOption =
		webSearchModeOptions.find((option) => option.value === normalizedWebSearchMode) ?? null;
	$: currentWebSearchModeLabel = currentWebSearchOption?.label ?? $i18n.t('Off');
	$: currentWebSearchBadgeLabel =
		normalizedWebSearchMode === 'native'
			? $i18n.t('Model Built-in')
			: normalizedWebSearchMode === 'auto'
				? getSmartWebSearchRouteLabel(
						(key, options) => $i18n.t(key, options),
						$config,
						hasResolvedSelectedModels ? selectedModelObjects : []
					)
				: currentWebSearchModeLabel;
	$: fallbackWebSearchMode =
		(['auto', 'halo', 'native', 'off'] as WebSearchMode[]).find((mode) =>
			webSearchModeOptions.some((option) => option.value === mode && !option.disabled)
		) ?? ('off' as WebSearchMode);

	const syncWebSearchModeWithOptions = () => {
		const normalizedMode = normalizeWebSearchMode(webSearchMode, 'off');
		if (
			hasResolvedSelectedModels &&
			!webSearchModeOptions.some(
				(option) => option.value === normalizedMode && option.disabled !== true
			) &&
			webSearchMode !== fallbackWebSearchMode
		) {
			webSearchMode = fallbackWebSearchMode;
		}
	};

	const setWebSearchModeFromUser = (nextMode: WebSearchMode) => {
		webSearchMode = normalizeWebSearchMode(nextMode, 'off');
		webSearchModeSource = 'user';
	};

	const setResponseHtmlFormatFromMenu = async (enabled: boolean) => {
		const previousValue = $settings?.responseHtmlFormat ?? false;

		settings.set({
			...($settings ?? {}),
			responseHtmlFormat: enabled
		});

		if (!localStorage.token) {
			return;
		}

		try {
			await saveUserSettingsPatch(localStorage.token, { responseHtmlFormat: enabled });
		} catch (error) {
			console.error('Failed to save HTML rendering setting:', error);

			if ((error as { status?: number })?.status !== 409) {
				settings.set({
					...($settings ?? {}),
					responseHtmlFormat: previousValue
				});
			}

			toast.error(tr('保存 HTML 渲染设置失败', 'Failed to save HTML rendering setting'));
		}
	};

	const disableImageGeneration = () => {
		imageGenerationEnabled = false;
		imageGenerationPanelOpen = false;
	};

	afterUpdate(() => {
		syncWebSearchModeWithOptions();
	});

	$: currentWebSearchTooltip = (() => {
		switch (normalizedWebSearchMode) {
			case 'auto':
				return tr(
					'智能联网已开启：会自动判断是否需要联网。',
					'Smart web search is enabled: it will automatically decide whether web search is needed.'
				);
			case 'native':
				return $i18n.t('模型原生联网搜索已开启');
			case 'halo':
				return $i18n.t('HaloWebUI 联网搜索已开启');
			default:
				return '';
		}
	})();

	// Active feature chips (web search, image generation) share one 28px pill with a
	// primary tint, matching the quick-command and settings chips beside them; 32px
	// on phones, the height of the quick-command chip there, so it is easier to tap.
	const featureBadgeBaseClass =
		'group shrink-0 h-7 max-sm:h-8 rounded-full flex items-center border transition-colors duration-200 cursor-pointer bg-primary-50 hover:bg-primary-100 dark:bg-primary-500/15 dark:hover:bg-primary-500/25 border-primary-200/80 dark:border-primary-500/30';
	const webSearchBadgeClass = `${featureBadgeBaseClass} px-2.5 gap-1.5`;
	const compactFeatureBadgeClass = `${featureBadgeBaseClass} px-1.5 gap-1`;
	const imageGenerationBadgeBaseClass = featureBadgeBaseClass;
	const imageGenerationBadgeClass = `${imageGenerationBadgeBaseClass} px-2.5 gap-1.5`;
	const featureBadgeLabelClass =
		'whitespace-nowrap text-primary-700 dark:text-primary-100 text-xs font-medium leading-none';
	const imageGenerationBadgeLabelClass = featureBadgeLabelClass;
	const featureBadgeIconSlotClass = 'relative flex size-4 items-center justify-center';
	const featureBadgePrimaryIconMotionClass =
		'transition-all duration-200 ease-out group-hover:scale-75 group-hover:opacity-0 group-focus:scale-75 group-focus:opacity-0';
	const featureBadgeCloseIconMotionClass =
		'absolute inset-0 m-auto size-3 scale-75 opacity-0 transition-all duration-200 ease-out group-hover:scale-100 group-hover:opacity-100 group-focus:scale-100 group-focus:opacity-100';
	const webSearchIconClass = 'size-4 text-primary-600 dark:text-primary-200';
	const imageGenerationIconClass = 'size-4 text-primary-600 dark:text-primary-200';
	const codeInterpreterIconClass = 'size-4 text-primary-600 dark:text-primary-200';
	const webSearchCloseIconClass = `${featureBadgeCloseIconMotionClass} text-primary-700 dark:text-primary-200`;
	const imageGenerationCloseIconClass = `${featureBadgeCloseIconMotionClass} text-primary-700 dark:text-primary-200`;
	const codeInterpreterCloseIconClass = `${featureBadgeCloseIconMotionClass} text-primary-700 dark:text-primary-200`;

	let showTools = false;
	let imageGenerationPanelOpen = false;
	// An image template's size / quality / background / count, handed to the panel to apply.
	let pendingImageTemplateConfig: ImageTemplateConfig | null = null;

	let loaded = false;

	let isComposing = false;

	let chatInputContainerElement;
	let chatInputElement;

	// The rich text composer (tiptap/ProseMirror) is fetched only while the
	// setting is on; with the plain textarea it was downloaded and parsed on every
	// page for nothing. It focuses itself when it mounts (autofocus).
	let RichTextInput: typeof import('../common/RichTextInput.svelte').default | null = null;
	// If its chunk cannot be fetched (offline, or a tab left open across a deploy
	// asking for a file that is gone), this page uses the plain textarea instead
	// of showing no input at all.
	let richTextInputFailed = false;
	const loadRichTextInput = () => {
		void import('../common/RichTextInput.svelte')
			.then((module) => {
				RichTextInput = module.default;
			})
			.catch((error) => {
				console.error('Rich text input failed to load; using the plain text box', error);
				richTextInputFailed = true;
			});
	};
	$: useRichTextInput = ($settings?.richTextInput ?? true) && !richTextInputFailed;
	$: if (useRichTextInput && !RichTextInput) loadRichTextInput();

	let filesInputElement;
	let commandsElement;

	let inputFiles;
	let dragged = false;
	let dragCounter = 0;

	let user = null;
	export let placeholder = '';

	let visionCapableModels = [];
	$: visionCapableModels = (
		atSelectedModel
			? [atSelectedModel]
			: selectedModels.map((modelId) => findModelByIdentity($models, modelId)).filter(Boolean)
	).filter((model) => model?.info?.meta?.capabilities?.vision ?? true);

	const scrollToBottom = () => {
		const element = document.getElementById('messages-container');
		element.scrollTo({
			top: element.scrollHeight,
			behavior: 'auto'
		});
	};

	const getCommand = () => {
		const chatInput = document.getElementById('chat-input');
		if (!chatInput) {
			return '';
		}

		return chatInputElement?.getWordAtDocPos?.() ?? '';
	};

	const replaceCommandWithText = (text: string) => {
		const chatInput = document.getElementById('chat-input');
		if (!chatInput) {
			return;
		}

		chatInputElement?.replaceCommandWithText?.(text);
	};

	const applyPromptExtras = (meta?: {
		attachments?: PromptAttachment[];
		missingFileCount?: number;
		dispatch?: string;
	}) => {
		if (!meta) return;
		if (Array.isArray(meta.attachments) && meta.attachments.length > 0) {
			const existingIds = new Set(files.map((f) => f?.id).filter(Boolean));
			const restored = restoreFilesFromSaved(meta.attachments).filter(
				(item) => !existingIds.has(item.id)
			);
			if (restored.length > 0) {
				files = [...files, ...restored];
			}
		}
		if ((meta.missingFileCount ?? 0) > 0) {
			toast.warning(`有 ${meta.missingFileCount} 个预设附件已失效，已跳过并保留其余内容`);
		}
		const rawDispatch = String(meta.dispatch ?? '').trim();
		if (rawDispatch) {
			const normalized = normalizeHermesRunOptions({ dispatch: rawDispatch }).dispatch;
			const usable = normalized ? dispatchForModel(normalized, showHermesOptions) : '';
			if (usable && !(modeBlockedReason && isModeDispatch(usable))) {
				hermesOptions = { ...hermesOptions, dispatch: usable };
			} else if (usable && modeBlockedReason && isModeDispatch(usable)) {
				const label = dispatchLabel(usable);
				toast.info(`当前对话不支持预设执行方式「${label}」（${modeBlockedReason}），已保留当前方式`);
			} else {
				const label = rawDispatch === 'hermes' ? 'Hermes 自己' : dispatchLabel(rawDispatch);
				toast.info(`当前模型不支持预设执行方式「${label}」，已保留当前方式`);
			}
		}
	};

	const focusAfterPromptInsert = async () => {
		await tick();
		const chatInput = document.getElementById('chat-input');
		if (chatInput instanceof HTMLTextAreaElement) {
			// bind:value fires no input event, so size the box and park the
			// caret after the inserted command here.
			chatInput.style.height = '';
			chatInput.style.height = Math.min(chatInput.scrollHeight, 320) + 'px';
			const end = chatInput.value.length;
			chatInput.setSelectionRange(end, end);
			chatInput.scrollTop = chatInput.scrollHeight;
		}
		chatInput?.focus();
	};

	const insertChatPromptItem = async (item: {
		content?: string;
		attachments?: PromptAttachment[];
		missingFileCount?: number;
		dispatch?: string;
	}) => {
		let body = item?.content ?? '';
		if (body.includes('{{')) {
			body = await textVariableHandler(body);
		}
		prompt = insertPromptBody(prompt, body);
		applyPromptExtras({
			attachments: item?.attachments,
			missingFileCount: item?.missingFileCount,
			dispatch: item?.dispatch
		});
		await focusAfterPromptInsert();
		if (body.includes('{{')) {
			await inputVariableHandler(body);
		}
	};

	let lastPromptInsertNonce = 0;
	$: if (promptToInsert && promptToInsert.nonce !== lastPromptInsertNonce) {
		lastPromptInsertNonce = promptToInsert.nonce;
		const item = promptToInsert.prompt;
		onPromptInserted?.();
		if (item) {
			const extraDispatch =
				typeof item.data?.dispatch === 'string' ? item.data.dispatch : undefined;
			void insertChatPromptItem({
				content: item.content ?? '',
				attachments: item.attachments,
				missingFileCount: item.missing_file_count,
				dispatch: extraDispatch
			});
		}
	}

	const insertTextAtCursor = async (text: string) => {
		const chatInput = document.getElementById('chat-input');
		if (!chatInput) {
			return;
		}

		text = await textVariableHandler(text);

		if (command) {
			replaceCommandWithText(text);
		} else {
			chatInputElement?.insertContent?.(text);
		}

		await tick();
		text = await inputVariableHandler(text);
		await tick();

		const chatInputContainer = document.getElementById('chat-input-container');
		if (chatInputContainer) {
			chatInputContainer.scrollTop = chatInputContainer.scrollHeight;
		}

		await tick();
		chatInputElement?.focus?.();
		chatInput?.dispatchEvent(new Event('input'));
	};

	const replaceLastWordInTextarea = (replacement: string) => {
		const lines = prompt.split('\n');
		const lastLine = lines.pop() ?? '';
		const words = lastLine.split(' ');
		words.pop();

		if (replacement) {
			words.push(replacement);
		}

		lines.push(words.join(' '));
		prompt = lines.join('\n');
	};

	const insertTextIntoTextareaPrompt = async (text: string) => {
		const textarea = document.getElementById('chat-input') as HTMLTextAreaElement | null;
		if (!textarea) {
			return;
		}

		text = await textVariableHandler(text);
		replaceLastWordInTextarea(text);

		await tick();
		text = await inputVariableHandler(text);
		await tick();

		textarea.focus();
		textarea.dispatchEvent(new Event('input'));
	};

	const getUploadLocalizeOptions = () => ({
		isAdmin: $_user?.role === 'admin'
	});

	const IMAGE_INPUT_MIME_TYPES = [
		'image/gif',
		'image/webp',
		'image/jpeg',
		'image/png',
		'image/avif'
	];

	const buildUploadedImageContentUrl = (id: string) => `${WEBUI_API_BASE_URL}/files/${id}/content`;

	const revokePreviewUrl = (value: unknown) => {
		if (typeof value === 'string' && value.startsWith('blob:')) {
			URL.revokeObjectURL(value);
		}
	};

	const createNamedImageFile = (blob: Blob, namePrefix: string) => {
		const mimeType = blob.type || 'image/png';
		const extension = mimeType.split('/').at(1)?.split('+').at(0) || 'png';
		const existingName = blob instanceof File ? blob.name : '';
		const filename = existingName || `${namePrefix}_${Date.now()}.${extension}`;
		return new File([blob], filename, { type: mimeType });
	};

	const setUploadFailure = (tempItemId: string, error: unknown) => {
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

		const item = files.find((candidate) => candidate?.itemId === tempItemId);
		if (!item) return; // removed while it was uploading
		Object.assign(item, {
			status: 'failed',
			error: localized.message,
			errorTitle: localized.title,
			errorHint: localized.hint,
			diagnostic
		});
		delete item.progress;
		files = files;

		toast.error(localizeFileUploadError(error, $i18n.t.bind($i18n), getUploadLocalizeOptions()));
	};

	// The attachment shows how much has gone out (UploadProgress); 100 = sent, the server
	// is still storing / reading it. Ignored once the item has finished or been removed.
	const setUploadProgress = (fileItem: { status: string; progress?: number }, percent: number) => {
		if (fileItem.status !== 'uploading' || fileItem.progress === percent) return;
		fileItem.progress = percent;
		files = files;
	};

	// Uploads of this composer by itemId: the picked file (for 重试) and the way to stop it.
	const uploads = new Map<string, { file: File; fullContext?: boolean; controller?: AbortController }>();

	// Sent again after the page was in the background, skipped when the same file was
	// uploaded before (reliable-upload). Resolves with the stored file, or null when it
	// failed (the item says why) or was removed.
	const runUpload = async (
		fileItem: { itemId: string; status: string; progress?: number; reused?: boolean },
		options: { process: boolean; processingMode?: string }
	) => {
		const entry = uploads.get(fileItem.itemId);
		if (!entry) return null;
		const controller = new AbortController();
		entry.controller = controller;
		try {
			const { file: uploadedFile, reused } = await uploadFileReliably(
				localStorage.token,
				entry.file,
				{
					...options,
					signal: controller.signal,
					onProgress: ({ percent }) => setUploadProgress(fileItem, percent),
					onRetry: () => setUploadProgress(fileItem, 0)
				}
			);
			if (!uploadedFile) {
				setUploadFailure(fileItem.itemId, new Error($i18n.t('Failed to upload file.')));
				return null;
			}
			uploads.delete(fileItem.itemId);
			// An earlier upload: removing it here must not delete it from the chats that use it.
			if (reused) fileItem.reused = true;
			return uploadedFile;
		} catch (e) {
			if (!isUploadCancelled(e)) setUploadFailure(fileItem.itemId, e);
			return null;
		} finally {
			if (entry.controller === controller) delete entry.controller;
		}
	};

	// Stops an upload still going on for an item being removed.
	const releaseUpload = (item) => {
		uploads.get(item?.itemId)?.controller?.abort();
		uploads.delete(item?.itemId);
	};

	const retryUpload = async (item) => {
		const entry = uploads.get(item?.itemId);
		if (!entry || item.status !== 'failed') return;
		Object.assign(item, {
			status: 'uploading',
			progress: 0,
			error: '',
			errorTitle: '',
			errorHint: '',
			diagnostic: null
		});
		files = files;
		if (item.type === 'image') await uploadImage(item);
		else await uploadDocument(item, entry.fullContext);
	};

	const uploadImageFileHandler = async (file: File) => {
		if ($_user?.role !== 'admin' && !($_user?.permissions?.chat?.file_upload ?? true)) {
			toast.error($i18n.t('You do not have permission to upload files.'));
			return null;
		}

		const tempItemId = uuidv4();
		const previewUrl = URL.createObjectURL(file);
		const fileItem = {
			type: 'image',
			id: null,
			url: '',
			name: file.name,
			size: file.size,
			content_type: file.type,
			status: 'uploading',
			progress: 0,
			error: '',
			errorTitle: '',
			errorHint: '',
			diagnostic: null,
			itemId: tempItemId,
			preview_url: previewUrl
		};

		if (fileItem.size == 0) {
			revokePreviewUrl(previewUrl);
			toast.error($i18n.t('You cannot upload an empty file.'));
			return null;
		}

		files = [...files, fileItem];
		uploads.set(tempItemId, { file });
		await uploadImage(fileItem);
	};

	const uploadImage = async (fileItem) => {
		const uploadedFile = await runUpload(fileItem, { process: false });
		if (!uploadedFile) return;

		if (uploadedFile.error) {
			toast.warning(
				localizeFileUploadError(uploadedFile.error, $i18n.t.bind($i18n), getUploadLocalizeOptions())
			);
		}

		fileItem.status = 'uploaded';
		fileItem.id = uploadedFile.id;
		fileItem.name = uploadedFile?.meta?.name ?? fileItem.name;
		fileItem.size = uploadedFile?.meta?.size ?? fileItem.size;
		fileItem.content_type = uploadedFile?.meta?.content_type ?? fileItem.content_type;
		fileItem.url = buildUploadedImageContentUrl(uploadedFile.id);
		revokePreviewUrl(fileItem.preview_url);
		delete fileItem.preview_url;
		delete fileItem.progress;

		files = files;
	};

	const uploadFileHandler = async (file, fullContext: boolean = false) => {
		if ($_user?.role !== 'admin' && !($_user?.permissions?.chat?.file_upload ?? true)) {
			toast.error($i18n.t('You do not have permission to upload files.'));
			return null;
		}

		const tempItemId = uuidv4();
		const fileItem = {
			type: 'file',
			file: '',
			id: null,
			url: '',
			name: file.name,
			collection_name: '',
			status: 'uploading',
			progress: 0,
			size: file.size,
			error: '',
			errorTitle: '',
			errorHint: '',
			diagnostic: null,
			itemId: tempItemId,
			...(fullContext ? { context: 'full', processing_mode: 'full_context' } : {})
		};

		if (fileItem.size == 0) {
			toast.error($i18n.t('You cannot upload an empty file.'));
			return null;
		}

		files = [...files, fileItem];
		uploads.set(tempItemId, { file, fullContext });
		await uploadDocument(fileItem, fullContext);
	};

	const uploadDocument = async (fileItem, fullContext: boolean = false) => {
		// Hermes reads the original file by host path, including archives and
		// binary media that the document extractor cannot process.
		const uploadedFile = await runUpload(fileItem, {
			process: !showHermesOptions,
			processingMode: !showHermesOptions && fullContext ? 'full_context' : undefined
		});

		if (!uploadedFile) return;

		console.log('File upload completed:', {
			id: uploadedFile.id,
			name: fileItem.name,
			collection: uploadedFile?.meta?.collection_name
		});

		if (uploadedFile.error) {
			console.warn('File upload warning:', uploadedFile.error);
			const notice = localizeFileUploadError(
				uploadedFile.diagnostic ?? uploadedFile.error,
				$i18n.t.bind($i18n),
				getUploadLocalizeOptions()
			);
			// Kept as the original file (video, archive …): a note, not a problem.
			if (uploadedFile.diagnostic?.code === 'stored_as_raw_attachment') toast.info(notice);
			else toast.warning(notice);
		}

		fileItem.status = 'uploaded';
		fileItem.file = uploadedFile;
		fileItem.id = uploadedFile.id;
		fileItem.collection_name =
			uploadedFile?.meta?.collection_name || uploadedFile?.collection_name;
		fileItem.processing_mode = uploadedFile?.meta?.processing_mode;
		if (uploadedFile?.meta?.processing_mode === 'full_context') {
			fileItem.context = 'full';
		} else if (uploadedFile?.meta?.processing_mode !== 'native_file') {
			delete fileItem.context;
		}
		fileItem.url = `${WEBUI_API_BASE_URL}/files/${uploadedFile.id}`;
		delete fileItem.progress;

		files = files;
	};

	const inputFilesHandler = async (inputFiles) => {
		console.log('Input files handler called with:', inputFiles);
		for (let file of inputFiles) {
			console.log('Processing file:', {
				name: file.name,
				type: file.type,
				size: file.size,
				extension: file.name.split('.').at(-1)
			});

			if (
				($config?.file?.max_size ?? null) !== null &&
				file.size > ($config?.file?.max_size ?? 0) * 1024 * 1024
			) {
				console.log('File exceeds max size limit:', {
					fileSize: file.size,
					maxSize: ($config?.file?.max_size ?? 0) * 1024 * 1024
				});
				toast.error(
					$i18n.t(`File size should not exceed {{maxSize}} MB.`, {
						maxSize: $config?.file?.max_size
					})
				);
				continue;
			}

			// Convert HEIC/HEIF to JPEG before processing
			if (isHeicFile(file)) {
				try {
					file = await convertHeicToJpeg(file);
				} catch (err) {
					console.error('HEIC conversion failed:', err);
					toast.error($i18n.t('Failed to convert HEIC image'));
					continue;
				}
			}

			if (IMAGE_INPUT_MIME_TYPES.includes(file['type'])) {
				// 看图兜底: with a 看图模型 set, the server turns images into words for these models.
				if (visionCapableModels.length === 0 && !$config?.features?.vision_fallback) {
					toast.error($i18n.t('Selected model(s) do not support image inputs'));
					continue;
				}
				if (!isAnimatedImage(file)) {
					file = await compressImageForUpload(file, imageCompressionPlan($settings), 'Image');
				}

				await uploadImageFileHandler(file);
			} else if (isVideoFile(file) && !showHermesOptions && visionCapableModels.length > 0) {
				// The video goes as the original file; its frames, as one picture, are what the
				// models that read images can actually look at. (Hermes opens the video itself.)
				const sheet = videoContactSheet(file);
				await uploadFileHandler(file);
				const picture = await sheet;
				if (picture) await uploadImageFileHandler(picture);
			} else {
				await uploadFileHandler(file);
			}
		}
	};

	const removeInputFile = async (fileIdx: number) => {
		const file = files[fileIdx];
		if (!file) {
			return;
		}

		releaseUpload(file);
		if (file.itemId && file.id && !file.reused && file.type !== 'collection' && !file?.collection) {
			try {
				await deleteFileById(localStorage.token, file.id);
			} catch (error) {
				console.error('Failed to delete uploaded file:', error);
			}
		}

		revokePreviewUrl(file?.preview_url);
		files.splice(fileIdx, 1);
		files = files;
	};

	// Esc in the composer stops the running reply (and drops a one-off @model
	// pick) only when it is not doing something else: closing the `/` `#` `@`
	// menu or cancelling IME input used to stop a hermes task that had been
	// running for minutes.
	const shouldEscapeStopResponse = (event: KeyboardEvent) =>
		!event.isComposing &&
		event.keyCode !== 229 &&
		!isComposing &&
		!document.getElementById('commands-container') &&
		!document.getElementById('suggestions-container');

	const handleKeyDown = (event: KeyboardEvent) => {
		if (event.key === 'Escape') {
			console.log('Escape');
			dragCounter = 0;
			dragged = false;
		}
	};

	const onDragEnter = (e) => {
		if (!e.dataTransfer?.types?.includes('Files')) return;
		dragCounter++;
		dragged = true;
	};

	const onDragOver = (e) => {
		e.preventDefault();
	};

	const onDragLeave = () => {
		if (dragCounter > 0) dragCounter--;
		if (dragCounter === 0) dragged = false;
	};

	const onDrop = async (e) => {
		e.preventDefault();

		dragCounter = 0;
		dragged = false;

		if (e.dataTransfer?.files) {
			const inputFiles = Array.from(e.dataTransfer?.files);
			if (inputFiles && inputFiles.length > 0) {
				await inputFilesHandler(inputFiles);
			}
		}
	};

	onMount(async () => {
		suggestions = ['@', '/', '#', '$'].map((char) => ({
			char,
			render: getSuggestionRenderer(CommandSuggestionList, {
				i18n,
				onSelect: (event) => {
					const { type, data } = event;

					if (type === 'model') {
						atSelectedModel = data;
					} else if (
						type === 'prompt' &&
						data &&
						!data.isHermesCommand &&
						!data.isDefaultSuggestion
					) {
						applyPromptExtras({
							attachments: data.attachments,
							missingFileCount: data.missing_file_count,
							dispatch: data.data?.dispatch
						});
					}

					document.getElementById('chat-input')?.focus();
				},
				insertTextHandler: insertTextAtCursor,
				onUpload: (event) => {
					const { type, data } = event;

					if (type === 'file') {
						if (files.find((file) => file.id === data.id)) {
							return;
						}

						files = [
							...files,
							{
								...data,
								status: 'processed'
							}
						];
					} else {
						if (files.find((file) => file.url === data || file.name === data)) {
							return;
						}

						dispatch('upload', event);
					}
				}
			})
		}));

		loaded = true;

		window.setTimeout(() => {
			const chatInput = document.getElementById('chat-input');
			chatInput?.focus();
		}, 0);

		window.addEventListener('keydown', handleKeyDown);

		await tick();

		const dropzoneElement = document.getElementById('chat-container');

		dropzoneElement?.addEventListener('dragenter', onDragEnter);
		dropzoneElement?.addEventListener('dragover', onDragOver);
		dropzoneElement?.addEventListener('drop', onDrop);
		dropzoneElement?.addEventListener('dragleave', onDragLeave);
	});

	onDestroy(() => {
		window.removeEventListener('keydown', handleKeyDown);

		const dropzoneElement = document.getElementById('chat-container');

		if (dropzoneElement) {
			dropzoneElement?.removeEventListener('dragenter', onDragEnter);
			dropzoneElement?.removeEventListener('dragover', onDragOver);
			dropzoneElement?.removeEventListener('drop', onDrop);
			dropzoneElement?.removeEventListener('dragleave', onDragLeave);
		}

		for (const file of files) {
			revokePreviewUrl(file?.preview_url);
		}
	});
</script>

<FilesOverlay show={dragged} />

<ToolServersModal bind:show={showTools} {selectedToolIds} {selectedSkillIds} />
<InputVariablesModal
	bind:show={showInputVariablesModal}
	variables={inputVariables}
	onSave={inputVariablesModalCallback}
/>

{#if loaded}
	<div class="w-full font-primary">
		<div class=" mx-auto inset-x-0 bg-transparent flex justify-center">
			<div
				class="flex flex-col px-3 {($settings?.widescreenMode ?? null)
					? 'max-w-full'
					: 'max-w-5xl'} w-full"
			>
				<!-- Placed from the top of Chat.svelte's bottom block: over the notices there (a
				     background run's bar) it covered their buttons. -->
				<div>
					{#if autoScroll === false && history?.currentId}
						<div
							class=" absolute -top-12 left-0 right-0 flex justify-center z-30 pointer-events-none"
						>
							<button
								type="button"
								class="liquid-glass-scroll-button p-1.5 rounded-full pointer-events-auto transition-all"
								aria-label={tr('滚动到最新', 'Scroll to latest')}
								title={tr('滚动到最新', 'Scroll to latest')}
								on:click={() => {
									autoScroll = true;
									scrollToBottom();
								}}
							>
								<svg
									xmlns="http://www.w3.org/2000/svg"
									viewBox="0 0 20 20"
									fill="currentColor"
									class="w-5 h-5"
								>
									<path
										fill-rule="evenodd"
										d="M10 3a.75.75 0 01.75.75v10.638l3.96-4.158a.75.75 0 111.08 1.04l-5.25 5.5a.75.75 0 01-1.08 0l-5.25-5.5a.75.75 0 111.08-1.04l3.96 4.158V3.75A.75.75 0 0110 3z"
										clip-rule="evenodd"
									/>
								</svg>
							</button>
						</div>
					{/if}
				</div>

				<div class="w-full relative">
					<!-- Only the "Talking to" row lives here. Search / tool / image toggles show in the
					     input's own button row and must not render this empty gradient band. -->
					{#if atSelectedModel !== undefined}
						<div
							class="px-3 pb-0.5 pt-1.5 text-left w-full flex flex-col absolute bottom-0 left-0 right-0 bg-linear-to-t from-white dark:from-gray-900 z-10"
						>
							{#if atSelectedModel !== undefined}
								<div class="flex min-w-0 items-center justify-between gap-2 w-full">
									<div
										class="pl-[1px] flex min-w-0 flex-1 items-center gap-2 text-sm dark:text-gray-500"
									>
										<ModelIcon
											alt="model profile"
											className="size-3.5 max-w-[28px] shrink-0 rounded-lg"
											src={atSelectedModelListItem?.info?.meta?.profile_image_url ??
												atSelectedModelListItem?.meta?.profile_image_url ??
												`${WEBUI_BASE_URL}/static/favicon.png`}
										/>
										<div class="flex min-w-0 translate-y-[0.5px] items-baseline gap-1">
											<span class="shrink-0">这条交给</span>
											<span
												class="min-w-0 truncate font-medium"
												title={getModelChatDisplayName(atSelectedModel)}
											>
												{getModelChatDisplayName(atSelectedModel)}
											</span>
											<span class="shrink-0">回答</span>
										</div>
									</div>
									<div class="shrink-0">
										<button
											class="flex shrink-0 items-center dark:text-gray-500"
											aria-label={$i18n.t('Cancel selected model')}
											on:click={() => {
												atSelectedModel = undefined;
											}}
										>
											<XMark />
										</button>
									</div>
								</div>
							{/if}
						</div>
					{/if}


					{#if !useRichTextInput}
						<Commands
							bind:this={commandsElement}
							bind:prompt
							bind:files
							hermes={showHermesOptions}
							insertTextHandler={insertTextIntoTextareaPrompt}
							on:upload={(e) => {
								dispatch('upload', e.detail);
							}}
							on:select={(e) => {
								const data = e.detail;

								if (data?.type === 'model') {
									atSelectedModel = data.data;
								} else if (
									data?.type === 'prompt' &&
									data.data &&
									!data.data.isHermesCommand &&
									!data.data.isDefaultSuggestion
								) {
									applyPromptExtras({
										attachments: data.data.attachments,
										missingFileCount: data.data.missing_file_count,
										dispatch: data.data.data?.dispatch
									});
								}

								document.getElementById('chat-input')?.focus();
							}}
						/>
					{/if}
				</div>
			</div>
		</div>

		<div class="bg-transparent pb-3 pt-1">
			<div
				class="{($settings?.widescreenMode ?? null)
					? 'max-w-full'
					: 'max-w-5xl'} px-2.5 {centered
					? 'md:px-9'
					: 'md:pl-[calc(2rem+54px)] md:pr-9'} mx-auto inset-x-0"
			>
				{#if cloudDraft}
					<div class="mb-2">
						<CloudDraftBanner
							draft={cloudDraft}
							deviceId={cloudDraftDeviceId}
							hasLocalContent={cloudDraftHasLocal}
							onApply={(row) => onApplyCloudDraft?.(row)}
							onDismiss={(row) => onDismissCloudDraft?.(row)}
						/>
					</div>
				{/if}
				<div class="">
					<input
						bind:this={filesInputElement}
						bind:files={inputFiles}
						type="file"
						hidden
						multiple
						on:change={async () => {
							if (inputFiles && inputFiles.length > 0) {
								const _inputFiles = Array.from(inputFiles);
								await inputFilesHandler(_inputFiles);
							} else {
								toast.error($i18n.t(`File not found.`));
							}

							filesInputElement.value = '';
						}}
					/>

					<form
							class="w-full flex gap-1.5"
							on:submit|preventDefault={() => {
								if (!hasSubmittableContent) return;
								// check if selectedModels support image input
								submitDraft();
							}}
						>
							<div
								class="halo-composer flex-1 flex flex-col relative w-full px-1 pt-1 dark:text-gray-100"
								data-halo-live={isResponding ? '' : undefined}
								dir={$settings?.chatDirection ?? 'auto'}
							>
								{#if hasActiveImageGenerationReference}
									<!-- One chip, not a card: on a phone the card plus the two toolbar
									     rows took about a third of the screen. -->
									<div class="px-2.5 mt-0.5 mb-1 pt-1.5" data-halo-image-reference>
										<div
											class="inline-flex max-w-full items-center gap-1.5 rounded-full border border-dashed border-primary-200/80 bg-primary-50/60 py-0.5 pl-0.5 pr-1 dark:border-primary-500/25 dark:bg-primary-950/20"
										>
											<span class="flex shrink-0 -space-x-2">
												{#each imageGenerationReferenceFiles.slice(0, 3) as file}
													<Image
														src={file.preview_url || file.url || file.content_url}
														alt="referenced generated image"
														className="shrink-0 outline-hidden focus:outline-hidden"
														imageClassName="size-6 rounded-full object-cover ring-2 ring-white dark:ring-gray-900"
													/>
												{/each}
											</span>
											<span
												class="min-w-0 truncate text-xs font-medium text-primary-700 dark:text-primary-200"
											>
												{tr(
													'引用上一轮生成图 {{count}} 张',
													'Referencing {{count}} generated image(s) from the previous turn',
													{ count: imageGenerationReferenceFiles.length }
												)}
											</span>
											<button
												type="button"
												class="shrink-0 rounded-full p-1 text-primary-700 transition hover:bg-primary-100 dark:text-primary-200 dark:hover:bg-primary-900/40"
												aria-label={tr('取消引用', 'Cancel reference')}
												title={tr('取消引用', 'Cancel reference')}
												on:click={() => onCancelImageGenerationReference?.()}
											>
												<XMark className="size-3.5" strokeWidth="2.5" />
											</button>
										</div>
									</div>
								{/if}

								{#if files.length > 0}
									<div
										class="px-2.5 mt-0.5 mb-1.5 pt-1.5 flex max-h-36 flex-wrap items-end gap-2 overflow-y-auto scrollbar-none"
									>
										{#each files as file, fileIdx}
											{#if file.type === 'image'}
												<div class="relative group shrink-0">
													<div
														class="relative flex items-center rounded-xl ring-1 ring-gray-200/60 dark:ring-white/10"
													>
														<Image
															src={file.preview_url || file.url}
															alt="input"
															imageClassName=" size-14 rounded-xl object-cover"
														/>
														{#if file.status === 'uploading'}
															<UploadProgress
																progress={file.progress}
																className="absolute inset-0 rounded-xl bg-black/50 text-white pointer-events-none"
															/>
														{:else if file.status === 'failed'}
															<button
																type="button"
																class="absolute inset-0 flex items-center justify-center rounded-xl bg-red-950/60 text-white disabled:opacity-70"
																title={[file.errorTitle, file.error].filter(Boolean).join('\n') ||
																	$i18n.t('Upload failed')}
																aria-label={$i18n.t('Retry')}
																data-upload-retry
																disabled={!uploads.has(file.itemId)}
																on:click={() => retryUpload(file)}
															>
																<ArrowPath className="size-5" strokeWidth="2" />
															</button>
														{/if}
														{#if !$config?.features?.vision_fallback && (atSelectedModel ? visionCapableModels.length === 0 : selectedModels.length !== visionCapableModels.length)}
															<Tooltip
																className=" absolute top-1 left-1"
																content={$i18n.t('{{ models }}', {
																	models: [
																		...(atSelectedModel ? [atSelectedModel] : selectedModels)
																	]
																		.filter((id) => !visionCapableModels.includes(id))
																		.join(', ')
																})}
															>
																<svg
																	xmlns="http://www.w3.org/2000/svg"
																	viewBox="0 0 24 24"
																	fill="currentColor"
																	class="size-4 fill-yellow-300"
																>
																	<path
																		fill-rule="evenodd"
																		d="M9.401 3.003c1.155-2 4.043-2 5.197 0l7.355 12.748c1.154 2-.29 4.5-2.599 4.5H4.645c-2.309 0-3.752-2.5-2.598-4.5L9.4 3.003ZM12 8.25a.75.75 0 0 1 .75.75v3.75a.75.75 0 0 1-1.5 0V9a.75.75 0 0 1 .75-.75Zm0 8.25a.75.75 0 1 0 0-1.5.75.75 0 0 0 0 1.5Z"
																		clip-rule="evenodd"
																	/>
																</svg>
															</Tooltip>
														{/if}
													</div>
													<div class=" absolute -top-1.5 -right-1.5">
														<button
															class="bg-gray-900/70 dark:bg-gray-700/90 text-white border border-white/20 dark:border-gray-500/30 rounded-full group-hover:visible invisible halo-touch-reveal transition backdrop-blur-sm p-px"
															type="button"
															on:click={async () => {
																await removeInputFile(fileIdx);
															}}
														>
															<svg
																xmlns="http://www.w3.org/2000/svg"
																viewBox="0 0 20 20"
																fill="currentColor"
																class="size-3.5"
															>
																<path
																	d="M6.28 5.22a.75.75 0 00-1.06 1.06L8.94 10l-3.72 3.72a.75.75 0 101.06 1.06L10 11.06l3.72 3.72a.75.75 0 101.06-1.06L11.06 10l3.72-3.72a.75.75 0 00-1.06-1.06L10 8.94 6.28 5.22z"
																/>
															</svg>
														</button>
													</div>
												</div>
											{:else}
												<FileItem
													className="w-60 shrink-0"
													item={file}
													name={file.name}
													type={file.type}
													size={file?.size}
													loading={file.status === 'uploading'}
													dismissible={true}
													edit={file.type !== 'vault_note'}
													retryable={file.status === 'failed' && uploads.has(file.itemId)}
													on:retry={() => retryUpload(file)}
													on:dismiss={async () => {
														releaseUpload(file);
														if (file.itemId && file.type !== 'collection' && !file?.collection) {
															if (file.id && !file.reused) {
																// This will handle both file deletion and Chroma cleanup
																await deleteFileById(localStorage.token, file.id);
															}
														}

														// Remove from UI state
														files.splice(fileIdx, 1);
														files = files;
													}}
													on:click={() => {
														console.log(file);
													}}
												/>
											{/if}
										{/each}
									</div>
								{/if}

								{#if hasSubmittableContent && !selectedModelIds.some(Boolean) && !steerNow}
									<div class="px-4 pt-2 text-xs text-amber-700 dark:text-amber-300" role="status">请先从顶部或星核选择模型，输入会保留</div>
								{:else if plannedGoal && !steerNow}
									<div class="px-4 pt-2 text-xs text-sky-700 dark:text-sky-300">
										协作 · {plannedGoal.startsWith('【仅分析】')?'仅分析，不发布':plannedGoal.startsWith('【手动发布】')?'完成后等待手动发布':'项目改动默认自动发布，可在目标开头写【手动发布】或【仅分析】'}
									</div>
								{:else if releaseTarget || (prompt && (hermesOptions.dispatch || hermesContinuation) && !steerNow)}
									<div class="flex flex-wrap items-center gap-x-2 px-3 pt-1 text-xs">
										{#if hermesOptions.dispatch || hermesContinuation}
											<span class="text-sky-700 dark:text-sky-300">
												{#if /^\s*\/[a-z][\w-]*(\s|$)/i.test(prompt)}本次按输入的命令执行
												{:else if hermesOptions.dispatch}本次 · {dispatchLabel(hermesOptions.dispatch)}
												{:else if hermesContinuation}接着上次 · {hermesContinuation.runner}{/if}
											</span>
										{/if}
										{#if releaseTarget}
											<button
												type="button"
												data-halo-release
												aria-pressed={!!releaseFor}
												aria-label="仅本条发送时追加「{RELEASE_INSTRUCTION}」"
												class="ml-auto inline-flex min-h-9 items-center gap-1.5 rounded-full px-3 font-medium [@media(pointer:coarse)]:min-h-10 {releaseFor
													? 'bg-amber-100 text-amber-900 dark:bg-amber-400/20 dark:text-amber-200'
													: 'bg-gray-500/5 text-gray-600 hover:bg-gray-500/10 dark:text-gray-300'}"
												on:click={() => (releaseFor = releaseFor ? null : { text: prompt, target: releaseTarget })}
											>
												<span aria-hidden="true" class="inline-flex h-4 w-7 items-center rounded-full p-0.5 {releaseFor ? 'justify-end bg-amber-600' : 'bg-gray-400'}">
													<span class="size-3 rounded-full bg-white"></span>
												</span>
												{releaseFor ? '本条追加「按发布流程做」' : RELEASE_INSTRUCTION}
											</button>
										{/if}
									</div>
								{:else if reportRun}
									<HermesQuickReplies
										replies={quickReplies}
										suggestions={runSuggestions}
										questions={runQuestions}
										reviews={reviewReplies}
										links={reportLinks}
										runner={reportRun.runner}
										runId={reportRun.runId}
										onSend={sendQuickReply}
										onAsk={() =>
											runnerSideChat.set({
												run_id: reportRun?.runId ?? '',
												agent: reportRun?.runner ?? '',
												chat_id: $chatId
											})}
									/>
								{/if}
								<!-- The box stops growing at 40% of the viewport (the frame's own height when
								     embedded in the Bookmark Hub) and scrolls inside, so the toolbar and send
								     button below it stay on screen however long the prompt gets. -->
								<div class="px-2.5">
									{#if useRichTextInput}
										<div
											class="scrollbar-hidden text-left bg-transparent dark:text-gray-100 outline-hidden w-full pt-3 px-1 resize-none h-fit max-h-[min(20rem,40dvh)] overflow-auto"
											id="chat-input-container"
										>
											<svelte:component
												this={RichTextInput}
												bind:this={chatInputElement}
												value={prompt}
												id="chat-input"
												messageInput={true}
												showFormattingToolbar={$settings?.showFormattingToolbar ?? false}
												insertPromptAsRichText={$settings?.insertPromptAsRichText ?? false}
												shiftEnter={!($settings?.ctrlEnterToSend ?? false) &&
													(!$mobile ||
														!(
															'ontouchstart' in window ||
															navigator.maxTouchPoints > 0 ||
															navigator.msMaxTouchPoints > 0
														))}
												placeholder={effectivePlaceholder}
												largeTextAsFile={$settings?.largeTextAsFile ?? false}
												autocomplete={$config?.features?.enable_autocomplete_generation &&
													($settings?.promptAutocomplete ?? false)}
												{suggestions}
												onChange={(content) => {
													prompt = content.md;
													command = getCommand();
												}}
												generateAutoCompletion={async (text) => {
													if (selectedModelIds.length === 0 || !selectedModelIds.at(0)) {
														toast.error($i18n.t('Please select a model first.'));
													}

													const res = await generateAutoCompletion(
														localStorage.token,
														selectedModelIds.at(0),
														text,
														history?.currentId
															? createMessagesList(history, history.currentId)
															: null,
														'search query',
														{
															skipTextEnhancements: shouldSkipTextEnhancements()
														}
													).catch((error) => {
														console.log(error);

														return null;
													});

													console.log(res);
													return res;
												}}
												oncompositionstart={() => (isComposing = true)}
												oncompositionend={() => (isComposing = false)}
												on:keydown={async (e) => {
													e = e.detail.event;

													const isCtrlPressed = e.ctrlKey || e.metaKey;
													const suggestionsContainerElement =
														document.getElementById('suggestions-container');

													// Read before any menu reacts to this key and closes.
													const escapeOnComposer =
														e.key === 'Escape' && shouldEscapeStopResponse(e);
													if (escapeOnComposer) {
														requestStop();
													}

													if (isCtrlPressed && e.key === 'Enter' && e.shiftKey) {
														e.preventDefault();
														createMessagePair(prompt);
													}

													if (prompt === '' && e.key == 'ArrowUp') {
														e.preventDefault();

														const userMessageElement = [
															...document.getElementsByClassName('user-message')
														]?.at(-1);

														if (userMessageElement) {
															userMessageElement.scrollIntoView({ block: 'center' });
															const editButton = [
																...document.getElementsByClassName('edit-user-message-button')
															]?.at(-1);

															editButton?.click();
														}
													}

													if (!suggestionsContainerElement) {
														if (
															!$mobile ||
															!(
																'ontouchstart' in window ||
																navigator.maxTouchPoints > 0 ||
																navigator.msMaxTouchPoints > 0
															)
														) {
															if (isComposing) {
																return;
															}

															const enterPressed =
																($settings?.ctrlEnterToSend ?? false)
																	? (e.key === 'Enter' || e.keyCode === 13) && isCtrlPressed
																	: (e.key === 'Enter' || e.keyCode === 13) && !e.shiftKey;

															if (enterPressed) {
																e.preventDefault();
																if (hasSubmittableContent) {
																	submitDraft();
																}
															}
														}
													}

													// Only the one-off @model pick is dropped. Web search, tools, skills and
													// image generation are the chat's saved choices; Esc used to switch them
													// all off (saved as the user's choice) when it only meant to close a
													// dialog or stop a reply.
													if (escapeOnComposer) {
														atSelectedModel = undefined;
													}
												}}
												on:paste={async (e) => {
													e = e.detail.event;

													const clipboardData = e.clipboardData || window.clipboardData;

													if (clipboardData && clipboardData.items) {
														for (const item of clipboardData.items) {
															if (item.type.indexOf('image') !== -1) {
																let blob = item.getAsFile();
																if (blob && isHeicFile(blob)) {
																	try {
																		blob = await convertHeicToJpeg(blob);
																	} catch (err) {
																		console.error('HEIC paste conversion failed:', err);
																		continue;
																	}
																}
																await uploadImageFileHandler(
																	createNamedImageFile(blob, 'Pasted_Image')
																);
															} else if (item.type === 'text/plain') {
																if ($settings?.largeTextAsFile ?? false) {
																	const text = clipboardData.getData('text/plain');

																	if (text.length > PASTED_TEXT_CHARACTER_LIMIT) {
																		e.preventDefault();
																		const blob = new Blob([text], { type: 'text/plain' });
																		const file = new File([blob], `Pasted_Text_${Date.now()}.txt`, {
																			type: 'text/plain'
																		});

																		await uploadFileHandler(file, true);
																	}
																}
															}
														}
													}
												}}
											/>
										</div>
									{:else}
										<textarea
											id="chat-input"
											dir="auto"
											bind:this={chatInputElement}
											class="scrollbar-hidden bg-transparent dark:text-gray-100 outline-hidden w-full pt-3 px-1 resize-none max-h-[min(20rem,40dvh)]"
											placeholder={effectivePlaceholder}
											bind:value={prompt}
											on:compositionstart={() => (isComposing = true)}
											on:compositionend={() => (isComposing = false)}
											on:keydown={async (e) => {
												const isCtrlPressed = e.ctrlKey || e.metaKey; // metaKey is for Cmd key on Mac

												const commandsContainerElement =
													document.getElementById('commands-container');

												// Read before any menu reacts to this key and closes.
												const escapeOnComposer =
													e.key === 'Escape' && shouldEscapeStopResponse(e);
												if (escapeOnComposer) {
													requestStop();
												}

												// Command/Ctrl + Shift + Enter to submit a message pair
												if (isCtrlPressed && e.key === 'Enter' && e.shiftKey) {
													e.preventDefault();
													createMessagePair(prompt);
												}

												if (prompt === '' && e.key == 'ArrowUp') {
													e.preventDefault();

													const userMessageElement = [
														...document.getElementsByClassName('user-message')
													]?.at(-1);

													const editButton = [
														...document.getElementsByClassName('edit-user-message-button')
													]?.at(-1);

													console.log(userMessageElement);

													userMessageElement.scrollIntoView({ block: 'center' });
													editButton?.click();
												}

												if (commandsContainerElement) {
													if (commandsContainerElement && e.key === 'ArrowUp') {
														e.preventDefault();
														commandsElement.selectUp();

														const commandOptionButton = [
															...document.getElementsByClassName('selected-command-option-button')
														]?.at(-1);
														commandOptionButton.scrollIntoView({ block: 'center' });
													}

													if (commandsContainerElement && e.key === 'ArrowDown') {
														e.preventDefault();
														commandsElement.selectDown();

														const commandOptionButton = [
															...document.getElementsByClassName('selected-command-option-button')
														]?.at(-1);
														commandOptionButton.scrollIntoView({ block: 'center' });
													}

													if (commandsContainerElement && e.key === 'Enter') {
														e.preventDefault();

														const commandOptionButton = [
															...document.getElementsByClassName('selected-command-option-button')
														]?.at(-1);

														if (e.shiftKey) {
															prompt = `${prompt}\n`;
														} else if (commandOptionButton) {
															commandOptionButton?.click();
														} else {
															document.getElementById('send-message-button')?.click();
														}
													}

													if (commandsContainerElement && e.key === 'Tab') {
														e.preventDefault();

														const commandOptionButton = [
															...document.getElementsByClassName('selected-command-option-button')
														]?.at(-1);

														commandOptionButton?.click();
													}
												} else {
													if (
														!$mobile ||
														!(
															'ontouchstart' in window ||
															navigator.maxTouchPoints > 0 ||
															navigator.msMaxTouchPoints > 0
														)
													) {
														if (isComposing) {
															return;
														}

														// Prevent Enter key from creating a new line
														const isCtrlPressed = e.ctrlKey || e.metaKey;
														const enterPressed =
															($settings?.ctrlEnterToSend ?? false)
																? (e.key === 'Enter' || e.keyCode === 13) && isCtrlPressed
																: (e.key === 'Enter' || e.keyCode === 13) && !e.shiftKey;

														console.log('Enter pressed:', enterPressed);

														if (enterPressed) {
															e.preventDefault();
														}

																// Submit the prompt when Enter key is pressed
																if (hasSubmittableContent && enterPressed) {
																	submitDraft();
																}
													}
												}

												if (e.key === 'Tab') {
													const words = extractCurlyBraceWords(prompt);

													if (words.length > 0) {
														const word = words.at(0);
														const fullPrompt = prompt;

														prompt = prompt.substring(0, word?.endIndex + 1);
														await tick();

														e.target.scrollTop = e.target.scrollHeight;
														prompt = fullPrompt;
														await tick();

														e.preventDefault();
														e.target.setSelectionRange(word?.startIndex, word.endIndex + 1);
													}

													e.target.style.height = '';
													e.target.style.height = Math.min(e.target.scrollHeight, 320) + 'px';
												}

												// Only the one-off @model pick is dropped. Web search, tools, skills and
												// image generation are the chat's saved choices; Esc used to switch them
												// all off (saved as the user's choice) when it only meant to close a
												// dialog or stop a reply.
												if (escapeOnComposer) {
													atSelectedModel = undefined;
												}
											}}
											rows="1"
											on:input={async (e) => {
												e.target.style.height = '';
												e.target.style.height = Math.min(e.target.scrollHeight, 320) + 'px';
											}}
											on:focus={async (e) => {
												e.target.style.height = '';
												e.target.style.height = Math.min(e.target.scrollHeight, 320) + 'px';
											}}
											on:paste={async (e) => {
												const clipboardData = e.clipboardData || window.clipboardData;

												if (clipboardData && clipboardData.items) {
													for (const item of clipboardData.items) {
														if (item.type.indexOf('image') !== -1) {
															let blob = item.getAsFile();
															if (blob && isHeicFile(blob)) {
																try {
																	blob = await convertHeicToJpeg(blob);
																} catch (err) {
																	console.error('HEIC paste conversion failed:', err);
																	continue;
																}
															}
															await uploadImageFileHandler(
																createNamedImageFile(blob, 'Pasted_Image')
															);
														} else if (item.type === 'text/plain') {
															if ($settings?.largeTextAsFile ?? false) {
																const text = clipboardData.getData('text/plain');

																if (text.length > PASTED_TEXT_CHARACTER_LIMIT) {
																	e.preventDefault();
																	const blob = new Blob([text], { type: 'text/plain' });
																	const file = new File([blob], `Pasted_Text_${Date.now()}.txt`, {
																		type: 'text/plain'
																	});

																	await uploadFileHandler(file, true);
																}
															}
														}
													}
												}
											}}
										/>
									{/if}
								</div>

								{#if recording}
									<div class="mt-1.5 mb-2.5 mx-1.5 max-w-full" dir="ltr">
										<VoiceRecording
											bind:recording
											className="p-1.5 w-full max-w-full"
											on:cancel={async () => {
												recording = false;
												await tick();
												document.getElementById('chat-input')?.focus();
											}}
											on:confirm={async (e) => {
												const text = String(e.detail?.text ?? '').trim();
												if (text) {
													prompt = appendTranscript(prompt, text).text;
												}
												recording = false;
												await tick();
												const chatInput = document.getElementById('chat-input');
												if (chatInput instanceof HTMLTextAreaElement) {
													chatInput.style.height = '';
													chatInput.style.height = Math.min(chatInput.scrollHeight, 320) + 'px';
													const end = chatInput.value.length;
													chatInput.setSelectionRange(end, end);
												}
												chatInput?.focus();
											}}
										/>
									</div>
								{:else}
								<div class=" flex justify-between mt-1.5 mb-3 mx-0.5 max-w-full" dir="ltr">
									<div
										class="ml-1 self-end flex items-center flex-1 min-w-0 gap-1"
										class:flex-wrap={isChatImageMode(imageGenerationEnabled, primarySelectedModel)}
									>
										<InputMenu
											bind:selectedToolIds
											bind:toolSelectionTouched
											bind:selectedSkillIds
											bind:skillSelectionTouched
											bind:webSearchMode
											{webSearchModeOptions}
											onWebSearchModeChange={setWebSearchModeFromUser}
											bind:imageGenerationEnabled
											bind:codeInterpreterEnabled
											responseHtmlFormat={$settings?.responseHtmlFormat ?? false}
											onResponseHtmlFormatChange={setResponseHtmlFormatFromMenu}
											uploadFilesHandler={() => {
												filesInputElement.click();
											}}
											uploadGoogleDriveHandler={async () => {
												try {
													const picker = await googleDrivePicker.load();
													if (!picker) return;
													const fileData = await picker.createPicker();
													if (fileData) {
														const file = new File([fileData.blob], fileData.name, {
															type: fileData.blob.type
														});
														await uploadFileHandler(file);
													} else {
														console.log('No file was selected from Google Drive');
													}
												} catch (error) {
													console.error('Google Drive Error:', error);
													toast.error(
														$i18n.t('Error accessing Google Drive: {{error}}', {
															error: error.message
														})
													);
												}
											}}
											uploadOneDriveHandler={async () => {
												try {
													const picker = await oneDrivePicker.load();
													if (!picker) return;
													const fileData = await picker.pickAndDownloadFile();
													if (fileData) {
														const file = new File([fileData.blob], fileData.name, {
															type: fileData.blob.type || 'application/octet-stream'
														});
														await uploadFileHandler(file);
													} else {
														console.log('No file was selected from OneDrive');
													}
												} catch (error) {
													console.error('OneDrive Error:', error);
												}
											}}
											onSelectAssistant={onActivateAssistant ? () => (showAssistantPicker = true) : null}
											onReferenceNote={$_user?.role === 'admin'
												? () => {
														// a # at the end lists the notes (Commands → Knowledge)
														prompt = `${prompt}${prompt && !/\s$/.test(prompt) ? ' ' : ''}#`;
													}
												: null}
											onClose={async () => {
												await tick();

												const chatInput = document.getElementById('chat-input');
												chatInput?.focus();
											}}
										>
											<button
												class="bg-transparent hover:bg-[var(--sc-bg,#f5f6f9)] text-[var(--sc-muted,#525e76)] hover:text-[var(--sc-text,#131d33)] dark:text-white dark:hover:bg-gray-800 transition rounded-full p-1.5 max-sm:p-2 max-md:min-w-10 max-md:min-h-10 [@media(hover:none)_and_(pointer:coarse)]:min-w-10 [@media(hover:none)_and_(pointer:coarse)]:min-h-10 inline-flex items-center justify-center"
												type="button"
												aria-label={$i18n.t('More')}
												data-halo-input-menu
											>
												<svg
													xmlns="http://www.w3.org/2000/svg"
													viewBox="0 0 20 20"
													fill="currentColor"
													class="size-5"
												>
													<path
														d="M10.75 4.75a.75.75 0 0 0-1.5 0v4.5h-4.5a.75.75 0 0 0 0 1.5h4.5v4.5a.75.75 0 0 0 1.5 0v-4.5h4.5a.75.75 0 0 0 0-1.5h-4.5v-4.5Z"
													/>
												</svg>
											</button>
										</InputMenu>

										{#if $config?.features?.enable_image_generation && ($_user.role === 'admin' || $_user?.permissions?.features?.image_generation) && (imageGenerationEnabled || imageGenerationPanelOpen)}
											{#if imageGenerationEnabled}
												<Tooltip
													content={tr(
														'图片生成已开启，点击关闭',
														'Image generation is on. Click to disable'
													)}
													placement="top"
												>
													<button
														type="button"
														class={imageGenerationBadgeClass}
														aria-label={tr('关闭图片生成', 'Disable image generation')}
														on:click={disableImageGeneration}
													>
														<span class={featureBadgeIconSlotClass}>
															<ImageIcon
																class={`${imageGenerationIconClass} ${featureBadgePrimaryIconMotionClass}`}
																strokeWidth={1.9}
															/>
															<XMark className={imageGenerationCloseIconClass} strokeWidth="2.5" />
														</span>
														<span class={imageGenerationBadgeLabelClass}>
															{tr('图片', 'Image')}
														</span>
													</button>
												</Tooltip>
											{/if}

											<ImageGenerationPanel
												bind:open={imageGenerationPanelOpen}
												bind:prompt
												bind:imageGenerationEnabled
												bind:imageGenerationOptions
												bind:pendingTemplateConfig={pendingImageTemplateConfig}
												bind:rememberedConfig={rememberedImageConfig}
												currentModel={primarySelectedModel}
												hasReferenceImage={hasReferenceImageForImageGeneration}
											/>
										{/if}

										<!-- Keep both prompt pickers reachable on narrow toolbars. -->
										<div
											data-halo-composer-toolbar
											class="flex gap-1 items-center overflow-x-auto scrollbar-none flex-1 {isChatImageMode(
												imageGenerationEnabled,
												primarySelectedModel
											)
												? 'min-w-[10rem]'
												: 'min-w-0'}"
										>
											<QuickCommands
												imageMode={isChatImageMode(imageGenerationEnabled, primarySelectedModel)}
												hermes={showHermesOptions}
												on:select={async (e) => {
													const chip = e.detail;
													if (chip?.config) {
														prompt = insertPromptBody(prompt, chip?.content ?? '');
														pendingImageTemplateConfig = chip.config;
														await focusAfterPromptInsert();
													} else {
														await insertChatPromptItem({
															content: chip?.content ?? '',
															attachments: chip?.attachments,
															missingFileCount: chip?.missingFileCount,
															dispatch: chip?.dispatch
														});
													}
												}}
											/>

											{#if toolServers.length + selectedToolIds.length > 0}
												<Tooltip
													content={$i18n.t('{{COUNT}} Available Tools', {
														COUNT: toolServers.length + selectedToolIds.length
													})}
												>
													<button
														class="translate-y-[0.5px] flex gap-1 items-center text-gray-600 dark:text-gray-300 hover:text-gray-700 dark:hover:text-gray-200 rounded-lg p-1 self-center transition"
														aria-label={$i18n.t('Available Tools')}
														type="button"
														on:click={() => {
															showTools = !showTools;
														}}
													>
														<Wrench className="size-4" strokeWidth="1.75" />

														<span class="text-sm font-medium text-gray-600 dark:text-gray-300">
															{toolServers.length + selectedToolIds.length}
														</span>
													</button>
												</Tooltip>
											{/if}

											{#if selectedSkillIds.length > 0}
												<Tooltip content={`已选择 ${selectedSkillIds.length} 个技能`}>
													<button
														class="translate-y-[0.5px] flex gap-1 items-center text-amber-700 dark:text-amber-300 hover:text-amber-800 dark:hover:text-amber-200 rounded-lg p-1 self-center transition"
														aria-label={$i18n.t('Selected Skills')}
														type="button"
														on:click={() => {
															showTools = !showTools;
														}}
													>
														<Sparkles className="size-4" />
														<span class="text-sm font-medium">
															{selectedSkillIds.length}
														</span>
													</button>
												</Tooltip>
											{/if}

											{#if activeAssistant}
												<Tooltip
													content={`${tr('当前助手', 'Current Assistant')}: ${activeAssistant.name}${activeAssistant.description ? `\n${activeAssistant.description}` : ''}`}
													placement="top"
												>
													<button
														type="button"
														class={`${featureBadgeBaseClass} px-2.5 py-1.5 gap-1.5 max-w-[13rem]`}
														aria-label={tr('关闭助手 {{name}}', 'Close assistant {{name}}', {
															name: activeAssistant.name
														})}
														on:click={() => {
															onDeactivateAssistant?.();
														}}
													>
														<span class="shrink-0 text-sm leading-none">
															{activeAssistant.emoji}
														</span>
														<span class={`${featureBadgeLabelClass} truncate`}>
															{activeAssistant.name}
														</span>
														<XMark
															className="size-3 text-slate-500 dark:text-slate-300 shrink-0"
															strokeWidth="2.25"
														/>
													</button>
												</Tooltip>
											{/if}

											{#if $_user}
												{#if webSearchFeatureEnabled && ($_user.role === 'admin' || $_user?.permissions?.features?.web_search) && webSearchActive}
													<Tooltip
														content={`${currentWebSearchTooltip} ${tr('点击关闭', 'Click to disable')}`}
														placement="top"
													>
														<button
															type="button"
															class={webSearchBadgeClass}
															aria-label={$i18n.t('关闭联网搜索')}
															on:click={() => {
																setWebSearchModeFromUser('off');
															}}
														>
															<span class={featureBadgeIconSlotClass}>
																<GlobeAlt
																	className={`${webSearchIconClass} ${featureBadgePrimaryIconMotionClass}`}
																	strokeWidth="1.75"
																/>
																<XMark className={webSearchCloseIconClass} strokeWidth="2.5" />
															</span>
															<span class={featureBadgeLabelClass}>
																{currentWebSearchBadgeLabel}
															</span>
														</button>
													</Tooltip>
												{/if}

												{#if $config?.features?.enable_code_interpreter && ($_user.role === 'admin' || $_user?.permissions?.features?.code_interpreter) && codeInterpreterEnabled}
													<Tooltip content={$i18n.t('已开启代码解释器，点击关闭')} placement="top">
														<button
															type="button"
															class={compactFeatureBadgeClass}
															aria-label={$i18n.t('关闭代码解释器')}
															on:click={() => {
																codeInterpreterEnabled = false;
															}}
														>
															<span class={featureBadgeIconSlotClass}>
																<CommandLine
																	className={`${codeInterpreterIconClass} ${featureBadgePrimaryIconMotionClass}`}
																	strokeWidth="1.75"
																/>
																<XMark
																	className={codeInterpreterCloseIconClass}
																	strokeWidth="2.5"
																/>
															</span>
														</button>
													</Tooltip>
												{/if}
											{/if}

											<ModePicker
												bind:options={hermesOptions}
												hermes={showHermesOptions}
												blockedReason={modeBlockedReason}
											/>
											{#if showHermesOptions}
												<HermesRunOptions
													bind:options={hermesOptions}
													continuation={hermesContinuation}
												/>
											{/if}

											</div>
											</div>

									<div class="self-end flex items-center gap-1 max-sm:gap-1.5 mr-1 shrink-0">
										<!-- Phones have little room here: the ring shows once it is worth a look. -->
										{#if contextUsage && (!$mobile || contextUsage.ratio >= CONTEXT_WARN_RATIO)}
											<div class="flex items-center self-center">
												<ContextUsageRing
													usage={contextUsage}
													{canHandoff}
													{handingOff}
													{onHandoff}
												/>
											</div>
										{/if}
										{#if canUseSTT}
											<Tooltip content={$i18n.t('Voice Input')}>
												<button
													id="voice-input-button"
													type="button"
													class="text-gray-600 dark:text-gray-300 hover:text-gray-800 dark:hover:text-white hover:bg-gray-100 dark:hover:bg-gray-800 transition rounded-full p-[7px] max-sm:p-2.5 max-md:min-w-10 max-md:min-h-10 [@media(hover:none)_and_(pointer:coarse)]:min-w-10 [@media(hover:none)_and_(pointer:coarse)]:min-h-10 inline-flex items-center justify-center focus-visible:ring-2 focus-visible:ring-primary-500/50"
													aria-label={$i18n.t('Voice Input')}
													on:click={() => {
														recording = true;
													}}
												>
													<Mic className="size-5" />
												</button>
											</Tooltip>
										{/if}
										{#if isResponding}
											<!-- Wider apart on phones while keeping 3 buttons within 373px. -->
											<div class=" flex items-center gap-1 max-sm:gap-1.5">
												{#if hasSubmittableContent}
													<!-- Send while a reply runs: guidance into a hermes run, else queued
													     for after the reply. Only Enter could do this before; on a phone
													     there is no Enter. -->
													<Tooltip
														content={steerNow
															? $i18n.t('Steer the running task')
															: $i18n.t('Queue message')}
													>
														<button
															id="steer-message-button"
															data-halo-composer-action={steerNow ? 'steer' : 'queue'}
															class="{steerNow
																? 'bg-primary-600 text-white hover:bg-primary-700'
																: 'bg-gray-200 text-gray-700 hover:bg-gray-300 dark:bg-gray-700 dark:text-gray-100 dark:hover:bg-gray-600'} transition rounded-full p-[7px] max-sm:p-2.5 max-md:min-w-10 max-md:min-h-10 [@media(hover:none)_and_(pointer:coarse)]:min-w-10 [@media(hover:none)_and_(pointer:coarse)]:min-h-10 inline-flex items-center justify-center focus-visible:ring-2 focus-visible:ring-primary-500/50"
															type="button"
															aria-label={steerNow
																? $i18n.t('Steer the running task')
																: $i18n.t('Queue message')}
															on:click={() => {
																submitDraft();
															}}
														>
															{#if steerNow}
																<svg
																	xmlns="http://www.w3.org/2000/svg"
																	viewBox="0 0 24 24"
																	fill="none"
																	stroke="currentColor"
																	stroke-width="2"
																	class="size-5"
																>
																	<path
																		stroke-linecap="round"
																		stroke-linejoin="round"
																		d="M6 12 3.269 3.125A59.769 59.769 0 0 1 21.485 12 59.768 59.768 0 0 1 3.27 20.875L5.999 12Zm0 0h7.5"
																	/>
																</svg>
															{:else}
																<svg
																	xmlns="http://www.w3.org/2000/svg"
																	viewBox="0 0 16 16"
																	fill="currentColor"
																	class="size-5"
																>
																	<path
																		fill-rule="evenodd"
																		d="M8 14a.75.75 0 0 1-.75-.75V4.56L4.03 7.78a.75.75 0 0 1-1.06-1.06l4.5-4.5a.75.75 0 0 1 1.06 0l4.5 4.5a.75.75 0 0 1-1.06 1.06L8.75 4.56v8.69A.75.75 0 0 1 8 14Z"
																		clip-rule="evenodd"
																	/>
																</svg>
															{/if}
														</button>
													</Tooltip>
												{/if}
												<Tooltip
													content={stopArmed ? $i18n.t('Press again to stop the task') : $i18n.t('Stop')}
												>
													<button
														type="button"
														class="{stopArmed
															? 'bg-red-600 text-white hover:bg-red-700 border border-red-600 ring-2 ring-red-200 dark:border-red-500 dark:ring-red-800 shadow-xs'
															: 'bg-red-50 text-red-700 border border-red-200 hover:bg-red-100 hover:border-red-300 dark:border-transparent dark:bg-gray-700 dark:text-white dark:hover:bg-gray-800 shadow-xs'} transition rounded-full p-[7px] max-sm:p-2.5 max-md:min-w-10 max-md:min-h-10 [@media(hover:none)_and_(pointer:coarse)]:min-w-10 [@media(hover:none)_and_(pointer:coarse)]:min-h-10 inline-flex items-center justify-center"
														aria-label={stopArmed
															? $i18n.t('Press again to stop the task')
															: $i18n.t('Stop')}
														data-halo-stop-button
														data-halo-stop-armed={stopArmed ? 'true' : undefined}
														on:click={() => {
															requestStop();
														}}
													>
														<svg
															xmlns="http://www.w3.org/2000/svg"
															viewBox="0 0 24 24"
															fill="currentColor"
															class="size-5"
														>
															<path
																fill-rule="evenodd"
																d="M2.25 12c0-5.385 4.365-9.75 9.75-9.75s9.75 4.365 9.75 9.75-4.365 9.75-9.75 9.75S2.25 17.385 2.25 12zm6-2.438c0-.724.588-1.312 1.313-1.312h4.874c.725 0 1.313.588 1.313 1.313v4.874c0 .725-.588 1.313-1.313 1.313H9.564a1.312 1.312 0 01-1.313-1.313V9.564z"
																clip-rule="evenodd"
															/>
														</svg>
													</button>
												</Tooltip>
											</div>
										{:else if $config?.features?.enable_live_voice && $_user?.role === 'admin' && !hasSubmittableContent}
											<!-- 实时语音（Gemini Live）：输入框空着时占发送按钮位，有字或附件时让位给发送。 -->
											<Tooltip content="实时语音">
												<button
													id="live-voice-button"
													type="button"
													class="bg-primary-600/12 text-primary-600 hover:bg-primary-600/20 dark:bg-primary-500/15 dark:text-primary-400 dark:hover:bg-primary-500/25 transition rounded-full p-[7px] max-sm:p-2.5 max-md:min-w-10 max-md:min-h-10 [@media(hover:none)_and_(pointer:coarse)]:min-w-10 [@media(hover:none)_and_(pointer:coarse)]:min-h-10 inline-flex items-center justify-center focus-visible:ring-2 focus-visible:ring-primary-500/50"
													aria-label="实时语音"
													on:click={() => {
														primeLiveAudioContext();
														showLiveVoice.set(true);
													}}
												>
													<AudioLines class="size-5" />
												</button>
											</Tooltip>
										{:else}
											<div class="flex items-center group">
												{#if hasSubmittableContent}
													<SendMenu
														showThinkingOptions={true}
														onSend={() => {
															submitDraft();
														}}
														onSendWithThinking={(effort) => {
															reasoningEffort = effort;
															submitDraft();
														}}
														onSendToNewChat={() => {
															createMessagePair(prompt);
														}}
													/>
												{/if}

												<Tooltip content={tr('发送消息', 'Send message')}>
													<button
														id="send-message-button"
														class="halo-send {hasSubmittableContent
															? ''
															: 'disabled'} rounded-full p-[7px] max-sm:p-2.5 max-md:min-w-10 max-md:min-h-10 [@media(hover:none)_and_(pointer:coarse)]:min-w-10 [@media(hover:none)_and_(pointer:coarse)]:min-h-10 inline-flex items-center justify-center self-center"
														type="submit"
														disabled={!hasSubmittableContent}
														aria-label={tr('发送消息', 'Send message')}
													>
														<svg
															xmlns="http://www.w3.org/2000/svg"
															viewBox="0 0 16 16"
															fill="currentColor"
															class="size-5"
														>
															<path
																fill-rule="evenodd"
																d="M8 14a.75.75 0 0 1-.75-.75V4.56L4.03 7.78a.75.75 0 0 1-1.06-1.06l4.5-4.5a.75.75 0 0 1 1.06 0l4.5 4.5a.75.75 0 0 1-1.06 1.06L8.75 4.56v8.69A.75.75 0 0 1 8 14Z"
																clip-rule="evenodd"
															/>
														</svg>
													</button>
												</Tooltip>
											</div>
										{/if}
									</div>
								</div>
								{/if}
							</div>
						</form>
				</div>
			</div>
		</div>
	</div>
{/if}

{#if onActivateAssistant && AssistantPicker}
	<svelte:component
		this={AssistantPicker}
		bind:show={showAssistantPicker}
		mode="activate"
		on:select={(e) => onActivateAssistant?.(e.detail)}
	/>
{/if}
