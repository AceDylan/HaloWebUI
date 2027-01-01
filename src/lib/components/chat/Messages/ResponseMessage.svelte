<script lang="ts">
	import { toast } from 'svelte-sonner';
	import dayjs from 'dayjs';

	import { createEventDispatcher } from 'svelte';
	import { onMount, tick, getContext } from 'svelte';
	import { writable, type Writable } from 'svelte/store';
	import type { i18n as i18nType, t } from 'i18next';

	const i18n = getContext<Writable<i18nType>>('i18n');

	const dispatch = createEventDispatcher();

	import {
		config,
		mobile,
		models,
		settings,
		chatTitle,
		user,
		chatBookmarkIds,
		bookmarksState,
		socket,
		temporaryChatEnabled,
		hermesBackgroundRuns
	} from '$lib/stores';
	import { addBookmark, removeBookmarkByMessage } from '$lib/apis/bookmarks';
	import { generateMessagePicture } from '$lib/apis/chats';
	import { hasHtmlCard } from '$lib/utils/html-card';
	import HtmlCardButton from './ResponseMessage/HtmlCardButton.svelte';
	import {
		describeHermesReply,
		describeTeamNotice,
		isHermesAgentModelId,
		isPortableModeDispatch,
		parseHermesRunNotice,
		splitRunReport,
		splitTeamReport
	} from '$lib/utils/hermes';
	import SpeakButton from '$lib/components/common/SpeakButton.svelte';
	import { speechState } from '$lib/utils/speech-player';
	import { hasSpokenContent } from '$lib/utils/speech-text';
	// [REACTION_FEATURE] Commented out - reaction feature disabled for now
	// import {
	// 	addChatMessageReaction,
	// 	removeChatMessageReaction,
	// 	getChatMessageReactions
	// } from '$lib/apis/chats';
	import {
		copyToClipboard as _copyToClipboard,
		approximateToHumanReadable,
		sanitizeResponseContent,
		formatDate,
		removeAllDetails,
		stripThinkingBlocks
	} from '$lib/utils';
	import { WEBUI_BASE_URL } from '$lib/constants';
	import { translateWithDefault } from '$lib/i18n';
	import { resolveCopyFormattedPreference } from '$lib/utils/copy-format';
	import { saveUserSettingsPatch } from '$lib/utils/user-settings';

	import Name from './Name.svelte';
	import ModelIcon from '$lib/components/common/ModelIcon.svelte';
	import Image from '$lib/components/common/Image.svelte';
	import ImageHandoffActions from './ImageHandoffActions.svelte';
	import {
		classifyImageGenerationError,
		imageGenerationErrorHint,
		imageRequestHadReferences,
		type ImageGenerationErrorKind
	} from '$lib/utils/image-generation-errors';
	import ImageGenerationRun from './ImageGenerationRun.svelte';
	import { goto } from '$app/navigation';
	import {
		imageFileIdFromUrl,
		requestChatImageEdit,
		studioUrlForImage
	} from '$lib/utils/image-handoff';
	import Tooltip from '$lib/components/common/Tooltip.svelte';
	import Spinner from '$lib/components/common/Spinner.svelte';
	import WebSearchResults from './ResponseMessage/WebSearchResults.svelte';
	import WebSearchBadge from './ResponseMessage/WebSearchBadge.svelte';
	import Sparkles from '$lib/components/icons/Sparkles.svelte';
	import EllipsisHorizontal from '$lib/components/icons/EllipsisHorizontal.svelte';

	import {
		ChevronLeft,
		ChevronRight,
		PencilLine,
		Copy,
		GitBranchPlus,
		Info,
		PlayCircle,
		RefreshCw,
		Trash2,
		ListPlus,
		Eye,
		EyeOff,
		AlignLeft,
		Lightbulb,
		Globe,
		ArrowRight,
		Bookmark as BookmarkIcon,
		Columns2,
		ImagePlus,
		NotebookPen,
		SearchCheck
	} from 'lucide-svelte';
	import BranchCompare from './BranchCompare.svelte';
	import ExcerptEditor from '$lib/components/common/ExcerptEditor.svelte';
	import { excerptText, type Excerpt } from '$lib/utils/chat-excerpt';
	import { branchAnswers, chatAnswers } from '$lib/utils/branch-compare';
	import { handOff, HANDOFF_PATH, replyHandoff } from '$lib/utils/handoff';
	import { DropdownMenu } from 'bits-ui';
	import { flyAndScale } from '$lib/utils/transitions';
	import Dropdown from '$lib/components/common/Dropdown.svelte';

	import { artUrl } from '$lib/components/orbit/art';
	import { playOn } from '$lib/components/orbit/on';
	import { reportHasCrate } from '$lib/components/orbit/pilots';
	import { detectCrossReview } from '$lib/components/orbit/review-score';

	import Error from './Error.svelte';
	import HermesErrorRecovery, { showsHermesRecovery } from './HermesErrorRecovery.svelte';
	import { noticeHermesDownOnSend } from '$lib/stores/hermes-health';
	import Citations from './Citations.svelte';
	import CodeExecutions from './CodeExecutions.svelte';
	import ContentRenderer from './ContentRenderer.svelte';
	import TeamChatCard from '$lib/components/teams/TeamChatCard.svelte';
	import ModeDispatchCard from './ModeDispatchCard.svelte';
	import { critiqueReply } from '$lib/apis/discussions';
	import VideoTaskChatCard from './VideoTaskChatCard.svelte';
	import AutoDispatchCard from '$lib/components/auto/AutoDispatchCard.svelte';
	import TeamResultBar from '$lib/components/teams/TeamResultBar.svelte';
	import SidebarModeIcon from '$lib/components/layout/Sidebar/SidebarModeIcon.svelte';
	import MessageOutline from './MessageOutline.svelte';
	import ThinkingIndicator from './ThinkingIndicator.svelte';
	import GenerationElapsed from './GenerationElapsed.svelte';
	import DiscussionPanel from './DiscussionPanel.svelte';
	import FileItem from '$lib/components/common/FileItem.svelte';
	import GeneratedDownloads from './GeneratedDownloads.svelte';
	import { getModelChatDisplayName, getModelDisplayParts } from '$lib/utils/model-display';
	import { findModelByIdentity, getModelSelectionId } from '$lib/utils/model-identity';
	import {
		getRenderableMessageError,
		hasVisibleMessageFiles as messageHasVisibleFiles
	} from '$lib/utils/chat-message-errors';
	import type { HeadingItem } from '$lib/utils/headings';

	type MessageOutlineVisibilityContext = {
		scrollVisibleStore: Writable<boolean>;
		reveal: () => void;
	};

	interface MessageType {
		id: string;
		model: string;
		modelName?: string;
		content: string;
		files?: {
			type?: string;
			url?: string;
			content_url?: string;
			id?: string;
			name?: string;
			filename?: string;
			path?: string;
			source?: string;
			generated?: boolean;
			status?: string;
			slot_index?: number;
			error?: string;
			[key: string]: unknown;
		}[];
		timestamp: number;
		role: string;
		statusHistory?: {
			done: boolean;
			action: string;
			description: string;
			hidden?: boolean;
			error?: boolean;
			warning?: boolean;
			count?: number;
			failed?: number;
			total?: number;
			urls?: string[];
			query?: string;
			web_search_state?: string;
			query_details?: {
				query: string;
				providers?: string[];
				elapsed_ms?: number | null;
				count?: number;
				error?: string;
			}[];
		}[];
		status?: {
			done: boolean;
			action: string;
			description: string;
			hidden?: boolean;
			error?: boolean;
			warning?: boolean;
			count?: number;
			failed?: number;
			total?: number;
			urls?: string[];
			query?: string;
			web_search_state?: string;
		};
		done: boolean;
		stopped?: boolean;
		stoppedByUser?: boolean;
		completedAt?: number;
		discussion?: any;
		usage?: Record<string, unknown>;
		error?:
			| boolean
			| {
					content?: string;
					type?: string;
					[key: string]: unknown;
			  };
		sources?: string[];
		followUps?: string[];
		code_executions?: {
			uuid: string;
			name: string;
			code: string;
			language?: string;
			result?: {
				error?: string;
				output?: string;
				files?: { name: string; url: string }[];
			};
		}[];
		info?: {
			openai?: boolean;
			prompt_tokens?: number;
			completion_tokens?: number;
			total_tokens?: number;
			eval_count?: number;
			eval_duration?: number;
			prompt_eval_count?: number;
			prompt_eval_duration?: number;
			total_duration?: number;
			load_duration?: number;
			usage?: unknown;
		};
	}
	type MessageFile = NonNullable<MessageType['files']>[number];
	type MessageModel = {
		info?: { meta?: { capabilities?: { reasoning?: boolean } } };
		actions?: { id: string; [key: string]: unknown }[];
		[key: string]: unknown;
	};

	export let chatId = '';
	export let history;
	export let messageId;
	$: isAgentReply = isHermesAgentModelId(message?.model, $config?.hermes_agent_model_ids);

	let message: MessageType = history.messages?.[messageId] as MessageType;
	$: message = history.messages?.[messageId] as MessageType;
	// "codex · claude-chat": which runner and model a hermes reply came from.
	// The run details come from the backend (hermes' actual model when it
	// reports one), the choices from the message the reply answers.
	// Any other model's reply to a message sent with 方式 精答 / 讨论 / 协作 says so the same way.
	$: sentHermesOptions =
		(history.messages?.[message?.parentId as string] as any)?.hermesOptions ?? null;
	$: hermesReplyLabel = isAgentReply
		? describeHermesReply(
				((message as any)?.hermesRun ?? (message as any)?.hermes_run ?? null) as any,
				sentHermesOptions
			)
		: isPortableModeDispatch(sentHermesOptions?.dispatch)
			? describeHermesReply(null, { dispatch: sentHermesOptions.dispatch })
			: null;
	const tr = (key: string, defaultValue: string, options: Record<string, any> = {}) =>
		translateWithDefault($i18n, key, defaultValue, options);

	// A generated image goes on from here: "改这张" puts it in the message box
	// (Chat.svelte), "在工作台打开" opens it in the image studio as a reference
	// with the prompt that made it (the message this reply answers).
	$: imagePrompt = String((history.messages?.[message?.parentId as string] as any)?.content ?? '');
	const canHandOffImage = (url: unknown) =>
		Boolean(imageFileIdFromUrl(url, typeof window === 'undefined' ? '' : window.location.origin));
	const generatedImagePreviewActions = (file: any) =>
		canHandOffImage(file?.url)
			? [
					{
						id: 'edit',
						label: tr('改这张', 'Edit this'),
						run: () => {
							if (!requestChatImageEdit(String(file?.url ?? ''), String(file?.name ?? ''))) {
								toast.error(tr('这张图不能在这里修改', 'This image cannot be edited here'));
							}
						}
					},
					{
						id: 'studio',
						label: tr('在工作台打开', 'Open in the studio'),
						run: () => void goto(studioUrlForImage(String(file?.url ?? ''), imagePrompt))
					}
				]
			: [];

	// 独立联网状态标记：从 statusHistory 里的 web_search 状态推导出本条回答的最终联网状态。
	// 优先用后端给的显式 web_search_state（skipped/native_pending/searched），
	// 其余（Halo 模式等）按 count/done/error/warning 数值推断，避免依赖中文文案匹配。
	const computeWebSearchBadge = (
		statuses: NonNullable<MessageType['statusHistory']>,
		messageDone = false
	): { state: string; count: number } | null => {
		const web = (statuses ?? []).filter((s) => s?.action === 'web_search' && !s?.hidden);
		if (web.length === 0) return null;

		const last = web[web.length - 1];
		const count = Number(last?.count ?? last?.urls?.length ?? 0) || 0;

		if (last?.done === false && last?.web_search_state === 'deciding')
			// stopped before the decision came back: nothing was decided, so no badge
			return messageDone ? null : { state: 'deciding', count: 0 };
		if (last?.done === false) return { state: 'searching', count };

		const explicit = last?.web_search_state;
		if (explicit === 'skipped') return { state: 'skipped', count: 0 };
		if (explicit === 'native_pending') return { state: 'native_pending', count: 0 };
		if (explicit === 'searched' || count > 0) return { state: 'searched', count };

		if (last?.error) return { state: 'failed', count: 0 };
		if (last?.warning) return { state: 'no_results', count: 0 };
		return count > 0 ? { state: 'searched', count } : { state: 'no_results', count: 0 };
	};

	const webSearchBadgeLabel = (badge: { state: string; count: number } | null): string => {
		if (!badge) return '';
		switch (badge.state) {
			case 'deciding':
				return tr('判断是否联网…', 'Deciding on web search…');
			case 'searching':
				return tr('联网中…', 'Searching…');
			case 'searched':
				return badge.count > 0
					? tr('已联网 · {{count}} 源', 'Web · {{count}} sources', { count: badge.count })
					: tr('已联网', 'Web searched');
			case 'skipped':
				return tr('未联网', 'No web search');
			case 'native_pending':
				return tr('原生联网 · 模型决定', 'Native web · model decides');
			case 'no_results':
				return tr('联网无结果', 'Web · no results');
			case 'failed':
				return tr('联网失败', 'Web search failed');
			default:
				return tr('联网', 'Web');
		}
	};

	function getVisibleAssistantOutput(content: string): string {
		return sanitizeResponseContent(
			removeAllDetails(stripThinkingBlocks(content ?? '')).replace(/<tool_calls\b[^>]*\/>/gi, '')
		);
	}

	function hasDetailsOfType(content: string, type: string): boolean {
		return new RegExp(`<details\\b(?=[^>]*\\btype=["']${type}["'])`, 'i').test(
			content ?? ''
		);
	}

	function hasActiveDetailsOfType(content: string, type: string): boolean {
		const detailsRegex = new RegExp(
			`<details\\b(?=[^>]*\\btype=["']${type}["'])[^>]*>`,
			'gi'
		);
		let match: RegExpExecArray | null;

		while ((match = detailsRegex.exec(content ?? '')) !== null) {
			if (!/\bdone=["']?true["']?/i.test(match[0])) {
				return true;
			}
		}

		return false;
	}

	function hasRawThinkingOutput(content: string): boolean {
		return /<(think|thinking|reasoning)\b[^>]*>/i.test(content ?? '');
	}

	function hasActiveRawThinkingOutput(content: string): boolean {
		const openCount = (content.match(/<(think|thinking|reasoning)\b[^>]*>/gi) ?? []).length;
		const closeCount = (content.match(/<\/(think|thinking|reasoning)>/gi) ?? []).length;
		return openCount > closeCount;
	}

	$: messageContent = message?.content ?? '';
	$: hasVisibleAssistantOutput = getVisibleAssistantOutput(message?.content ?? '') !== '';
	$: visibleMessageFiles = (message?.files ?? []).filter(
		(file) => file?.source !== 'code_interpreter' && file?.generated !== true
	);
	const getTrimmedMessageFileValue = (value: unknown) =>
		typeof value === 'string' ? value.trim() : '';
	const getMessageFileUrl = (file: MessageFile) =>
		getTrimmedMessageFileValue(file?.url) || getTrimmedMessageFileValue(file?.content_url);
	const extractFileIdFromMessageFileUrl = (url: string) => {
		const match = url.match(/\/(?:api\/v1\/)?files\/([^/?#]+)(?:\/content)?(?:[?#].*)?$/);
		return match?.[1]?.trim() ?? '';
	};
	const getMessageFileStableId = (file: MessageFile) => {
		const directId = getTrimmedMessageFileValue(file?.id);
		if (directId) return directId;

		const url = getMessageFileUrl(file);
		return url ? extractFileIdFromMessageFileUrl(url) : '';
	};
	const getImageGenerationSlotIndex = (file: MessageFile) => {
		const rawSlotIndex = Number(file?.slot_index);
		return Number.isFinite(rawSlotIndex) && rawSlotIndex >= 0 ? rawSlotIndex : null;
	};
	const isImageGenerationResultFile = (file: MessageFile) =>
		file?.source === 'image_generation' ||
		file?.type === 'image_generation_error' ||
		(file?.type === 'image' &&
			file?.status === 'success' &&
			getImageGenerationSlotIndex(file) !== null);
	const isRenderableImageFile = (file: MessageFile) =>
		file?.type === 'image' && Boolean(getMessageFileUrl(file));
	const hasImageGenerationStatus = (statuses: NonNullable<MessageType['statusHistory']>) =>
		statuses.some((status) => !status?.hidden && status?.action === 'image_generation');
	const getImageGenerationResultKey = (file: MessageFile, index: number) => {
		const slotIndex = getImageGenerationSlotIndex(file);
		if (slotIndex !== null) return `slot:${slotIndex}`;

		const stableId = getMessageFileStableId(file);
		if (stableId) return `file:${stableId}`;

		const url = getMessageFileUrl(file);
		if (url) return `url:${url}`;

		return `index:${index}`;
	};
	const getMessageFileIdentityKeys = (file: MessageFile) => {
		const keys: string[] = [];
		const stableId = getMessageFileStableId(file);
		const url = getMessageFileUrl(file);

		if (stableId) keys.push(`file:${stableId}`);
		if (url) keys.push(`url:${url}`);

		return keys;
	};
	const mergeImageGenerationResultFile = (existing: MessageFile, incoming: MessageFile) => {
		const merged = { ...existing, ...incoming };

		if (!getTrimmedMessageFileValue(merged.id) && getTrimmedMessageFileValue(existing.id)) {
			merged.id = existing.id;
		}
		if (!getMessageFileUrl(merged) && getMessageFileUrl(existing)) {
			merged.url = existing.url;
			merged.content_url = existing.content_url;
		}
		if (merged.slot_index === undefined && existing.slot_index !== undefined) {
			merged.slot_index = existing.slot_index;
		}
		if (!merged.source && existing.source) {
			merged.source = existing.source;
		}

		return merged;
	};
	const deduplicateImageGenerationResultFiles = (files: MessageFile[]) => {
		const result: MessageFile[] = [];
		const seen = new Map<string, number>();

		for (const [index, file] of files.entries()) {
			const key = getImageGenerationResultKey(file, index);
			const existingIndex = seen.get(key);
			if (existingIndex !== undefined) {
				result[existingIndex] = mergeImageGenerationResultFile(result[existingIndex], file);
				continue;
			}

			seen.set(key, result.length);
			result.push(file);
		}

		return result;
	};
	const imageGenerationSlotNumber = (file: MessageFile, index: number) => {
		const slotIndex = getImageGenerationSlotIndex(file);
		return slotIndex !== null ? slotIndex + 1 : index + 1;
	};
	const imageGenerationErrorText = (file: MessageFile) => {
		if (file?.error_code === 'missing_image_result') {
			return tr('上游没有返回这张图片。', 'The upstream did not return this image.');
		}
		const text = `${file?.error ?? ''}`.trim();
		return text || tr('图片生成失败', 'Image generation failed');
	};
	const normalizeImageGenerationSlotCount = (value: unknown, fallback = 1) => {
		const parsed = Number(value);
		const count = Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
		return Math.max(1, Math.min(Math.floor(count), 4));
	};
	const imageGenerationGridColumns = (slotCount: number) => {
		if (slotCount <= 1) {
			return 1;
		}
		if (slotCount === 3) {
			return 3;
		}
		return 2;
	};
	const imageGenerationGridStyle = (slotCount: number) => {
		const columns = imageGenerationGridColumns(slotCount);
		const maxWidth = slotCount === 3 ? 660 : 560;
		return `grid-template-columns: repeat(${columns}, minmax(0, 1fr)); max-width: ${maxWidth}px;`;
	};
	const getImageGenerationStatusSlotCount = (
		statuses: NonNullable<MessageType['statusHistory']>
	) => {
		for (let index = statuses.length - 1; index >= 0; index -= 1) {
			const status = statuses[index];
			if (!status?.hidden && status?.action === 'image_generation') {
				const rawCount = status?.total ?? status?.count;
				const parsed = Number(rawCount);
				if (Number.isFinite(parsed) && parsed > 0) {
					return parsed;
				}
			}
		}
		return null;
	};
	const getImageGenerationHighestResultSlot = (files: MessageFile[]) =>
		files.reduce((highest, file) => {
			const slotIndex = getImageGenerationSlotIndex(file);
			return Math.max(highest, slotIndex ?? -1);
		}, -1);
	const getImageGenerationInferredSlotCount = (files: MessageFile[]) => {
		const highestSlot = getImageGenerationHighestResultSlot(files);
		return highestSlot >= 0 ? highestSlot + 1 : files.length;
	};
	const buildImageGenerationResultSlots = (files: MessageFile[], slotCount: number) => {
		const count = normalizeImageGenerationSlotCount(slotCount, files.length || 1);
		const slots: (MessageFile | null)[] = Array.from({ length: count }, () => null);
		let nextAvailableSlot = 0;

		for (const file of files) {
			let slotIndex = getImageGenerationSlotIndex(file) ?? -1;
			if (slotIndex < 0 || slotIndex >= count) {
				while (nextAvailableSlot < count && slots[nextAvailableSlot] !== null) {
					nextAvailableSlot += 1;
				}
				slotIndex = nextAvailableSlot;
			}
			if (slotIndex >= 0 && slotIndex < count) {
				slots[slotIndex] = file;
			}
		}

		return slots;
	};
	$: messageImageGenerationStatuses = message?.statusHistory ?? [
		...(message?.status ? [message?.status] : [])
	];
	$: hasImageGenerationResultStatus = hasImageGenerationStatus(messageImageGenerationStatuses);
	$: imageGenerationResultFiles = deduplicateImageGenerationResultFiles(
		visibleMessageFiles.filter(
			(file) =>
				isImageGenerationResultFile(file) ||
				(hasImageGenerationResultStatus && isRenderableImageFile(file))
		)
	).sort(
		(a, b) =>
			(getImageGenerationSlotIndex(a) ?? Number.MAX_SAFE_INTEGER) -
			(getImageGenerationSlotIndex(b) ?? Number.MAX_SAFE_INTEGER)
	);
	$: imageGenerationStatusSlotCount = getImageGenerationStatusSlotCount(messageImageGenerationStatuses);
	$: imageGenerationHighestResultSlot =
		getImageGenerationHighestResultSlot(imageGenerationResultFiles);
	$: imageGenerationResultSlotCount = normalizeImageGenerationSlotCount(
		imageGenerationStatusSlotCount ?? getImageGenerationInferredSlotCount(imageGenerationResultFiles),
		1
	);
	$: imageGenerationResultSlots = buildImageGenerationResultSlots(
		imageGenerationResultFiles,
		imageGenerationResultSlotCount
	);
	$: imageGenerationResultIdentityKeys = new Set(
		imageGenerationResultFiles.flatMap(getMessageFileIdentityKeys)
	);
	const isDuplicateOfImageGenerationResult = (file: MessageFile) =>
		getMessageFileIdentityKeys(file).some((key) => imageGenerationResultIdentityKeys.has(key));
	const isSeparateAttachmentWhenImageGenerationGridShown = (file: MessageFile) =>
		file?.type !== 'image' &&
		!isImageGenerationResultFile(file) &&
		!isDuplicateOfImageGenerationResult(file);
	$: showImageGenerationResultGrid = imageGenerationResultFiles.length > 0;
	// A finished image reply with a failed picture: say what the error likely
	// means and offer to draw again, also without the reference images when the
	// request edited some (edits are what the relay rejects most).
	$: imageGenerationFailedFile = showImageGenerationResultGrid
		? (imageGenerationResultSlots.find(
				(file) => file?.type === 'image_generation_error' || file?.status === 'failed'
			) ?? null)
		: null;
	$: imageRetryWithoutReferences =
		Boolean(imageGenerationFailedFile) &&
		(message as any)?.imageSourceScope !== 'none' &&
		imageRequestHadReferences(history.messages as any, message?.parentId as string);
	$: imageGenerationFailureHint = imageGenerationFailedFile
		? imageGenerationFailureHintText(
				classifyImageGenerationError(imageGenerationFailedFile.error),
				imageRetryWithoutReferences
			)
		: '';
	const imageGenerationFailureHintText = (kind: ImageGenerationErrorKind | null, hadReferences: boolean) =>
		imageGenerationErrorHint(kind, hadReferences, tr);
	$: otherVisibleMessageFiles = showImageGenerationResultGrid
		? visibleMessageFiles.filter(isSeparateAttachmentWhenImageGenerationGridShown)
		: visibleMessageFiles.filter((file) => !isImageGenerationResultFile(file));
	$: hasVisibleMessageFiles = messageHasVisibleFiles(message?.files);
	$: hasVisibleDiscussion = message?.discussion?.enabled === true;
	$: renderableMessageError = getRenderableMessageError(message?.error, message?.files);
	// 「继续」 / 「换模型重试」 under the chat's last Hermes reply that ended in an error.
	$: hermesRecovery = showsHermesRecovery({
		hermes: isAgentReply,
		error: renderableMessageError,
		last: isLastMessage,
		done: message?.done,
		readOnly
	});
	// The model that reply ran with: what hermes reported, else what the message asked for
	// ('' = hermes' default).
	type HermesRunModel = { model?: string | null } | null | undefined;
	type RecordedRun = { hermesRun?: HermesRunModel; hermes_run?: HermesRunModel };
	$: recordedRun = message as unknown as RecordedRun;
	$: hermesUsedModel = String(
		recordedRun?.hermesRun?.model ??
			recordedRun?.hermes_run?.model ??
			sentHermesOptions?.model ??
			''
	);
	$: hasAnyThinkingOutput =
		hasDetailsOfType(messageContent, 'reasoning') || hasRawThinkingOutput(messageContent);
	$: hasActiveThinkingOutput =
		hasActiveDetailsOfType(messageContent, 'reasoning') ||
		hasActiveRawThinkingOutput(messageContent);
	$: hasAnyToolCallOutput =
		hasDetailsOfType(messageContent, 'tool_calls') || /<tool_calls\b/i.test(messageContent);
	$: hasActiveToolCallOutput = hasActiveDetailsOfType(messageContent, 'tool_calls');
	$: displayStatusHistory = (
		message?.statusHistory ?? [...(message?.status ? [message?.status] : [])]
	).filter((status) => {
		if (status?.action === 'model_request') {
			return false;
		}

		if (hasVisibleAssistantOutput && status?.action === 'tool_loading') {
			return false;
		}

		// hermes' running commentary ("先看一下配置文件") says what the run is
		// doing; once the reply is done it says nothing any more.
		if (status?.action === 'hermes_interim' && message?.done) {
			return false;
		}

		return true;
	});
	$: latestDisplayStatus = displayStatusHistory.at(-1);
	$: hasActiveVisibleStatus = latestDisplayStatus?.done === false;
	$: webSearchBadge = computeWebSearchBadge(
		message?.statusHistory ?? [...(message?.status ? [message?.status] : [])],
		message?.done === true
	);
	// Per keyword: which searches answered and how long it took (the backend's
	// query_details on the final web_search status). Clicking "已联网 · N 源"
	// shows them.
	$: webSearchDetails = (() => {
		const withDetails = (message?.statusHistory ?? []).filter(
			(status) => status?.action === 'web_search' && Array.isArray(status?.query_details)
		);
		return (withDetails.at(-1)?.query_details ?? []).filter(
			(detail) => detail && typeof detail.query === 'string'
		);
	})();
	let showWebSearchDetails = false;
	// "未联网" is a way in: answer again with web search on.
	$: canRetryWithWebSearch =
		!readOnly &&
		message?.done === true &&
		Boolean($config?.features?.enable_web_search) &&
		message?.discussion?.enabled !== true;
	const WEB_SEARCH_PROVIDER_NAMES: Record<string, string> = {
		baidu: '百度',
		'baidu-ai': '百度 AI 搜索',
		zhihu: '知乎全网搜索',
		langsearch: 'LangSearch',
		zhipu: '智谱',
		'zhipu-mcp': '智谱 MCP',
		tavily: 'Tavily',
		exa: 'Exa',
		firecrawl: 'Firecrawl',
		anysearch: 'AnySearch',
		smart_search: 'Smart Search'
	};
	const webSearchProviderNames = (providers: unknown): string =>
		(Array.isArray(providers) ? providers : [])
			.map((provider) => `${provider ?? ''}`.trim())
			.filter(Boolean)
			.map((provider) => WEB_SEARCH_PROVIDER_NAMES[provider.toLowerCase()] ?? provider)
			.join(' + ');
	const webSearchSeconds = (elapsedMs: unknown): string =>
		typeof elapsedMs === 'number' && Number.isFinite(elapsedMs)
			? `${(elapsedMs / 1000).toFixed(elapsedMs < 10000 ? 1 : 0)}s`
			: '';
	$: hasActiveImageGenerationStatus =
		latestDisplayStatus?.action === 'image_generation' && latestDisplayStatus?.done === false;
	$: activeImageGenerationStatus = hasActiveImageGenerationStatus ? latestDisplayStatus : null;
	$: pendingImageGenerationSlotCount = normalizeImageGenerationSlotCount(
		activeImageGenerationStatus?.total ?? activeImageGenerationStatus?.count,
		1
	);
	$: pendingImageGenerationSlots = Array.from(
		{ length: pendingImageGenerationSlotCount },
		(_, index) => index
	);
	$: showImageGenerationPlaceholder =
		hasActiveImageGenerationStatus &&
		!message.done &&
		!message.error &&
		!renderableMessageError &&
		!hasVisibleAssistantOutput &&
		!hasVisibleMessageFiles;
	$: showInitialThinkingIndicator =
		!message.done &&
		!message.error &&
		!showImageGenerationPlaceholder &&
		!hasVisibleAssistantOutput &&
		!hasVisibleDiscussion &&
		!hasAnyThinkingOutput &&
		!hasAnyToolCallOutput;
	$: showContinuationIndicator =
		!showInitialThinkingIndicator &&
		!message.done &&
		!message.error &&
		!renderableMessageError &&
		!hasActiveThinkingOutput &&
		!hasActiveToolCallOutput &&
		!hasActiveVisibleStatus &&
		(hasVisibleAssistantOutput ||
			hasVisibleDiscussion ||
			hasAnyThinkingOutput ||
			hasAnyToolCallOutput ||
			hasVisibleMessageFiles ||
			displayStatusHistory.length > 0);

	export let siblings;

	export let gotoMessage: Function = () => {};
	export let showPreviousMessage: Function;
	export let showNextMessage: Function;

	export let updateChat: Function;
	export let editMessage: Function;
	export let saveMessage: Function;
	export let actionMessage: Function;
	export let deleteMessage: Function;

	export let submitMessage: Function;
	export let continueResponse: Function;
	export let regenerateResponse: Function;

	export let addMessages: Function;
	export let onBranchMessage: Function = () => {};
	export let branchingMessageId: string | null = null;
	export let branchSupported = false;

	export let isLastMessage = true;
	export let readOnly = false;
	export let forceExpandContent = false;
	/** When non-empty (聊天蒙眼比), masks the model's avatar and name until revealed. */
	export let blindLabel = '';

	let buttonsContainerElement: HTMLDivElement;
	let citationsRef: any = null;
	let buttonsScrollBound = false;
	let isBranching = false;
	let branchTooltip = '';

	$: isBranching = branchingMessageId === message?.id;
	$: branchTooltip = tr(
		isBranching ? 'Creating branch...' : 'Create branch',
		isBranching ? '正在创建分支...' : '创建分支'
	);

	function setupButtonsScroll() {
		if (buttonsContainerElement && !buttonsScrollBound) {
			buttonsScrollBound = true;
			buttonsContainerElement.addEventListener('wheel', function (event) {
				event.preventDefault();
				if (event.deltaY !== 0) {
					buttonsContainerElement.scrollLeft += event.deltaY;
				}
			});
		}
	}

	$: if (buttonsContainerElement) {
		setupButtonsScroll();
	}
	let showRegenerateMenu = false;
	let regenerateInput = '';

	$: modelSupportsThinking = model?.info?.meta?.capabilities?.reasoning ?? false;

	// [REACTION_FEATURE] Commented out - reaction feature disabled for now
	// let reactions: { name: string; user_ids: string[]; count: number }[] = [];
	// let showReactionPicker = false;
	// let reactionBtnEl: HTMLButtonElement;
	// let reactionPickerPos = { top: 0, left: 0 };
	// const QUICK_REACTIONS = ['+1', '-1', 'heart', 'laughing', 'thinking_face', 'eyes'];
	//
	// let _reactionsLoadedFor = '';
	// const loadReactions = async () => {
	// 	if (!chatId || !message?.id) return;
	// 	const key = `${chatId}:${message.id}`;
	// 	if (_reactionsLoadedFor === key) return;
	// 	_reactionsLoadedFor = key;
	// 	try {
	// 		reactions = (await getChatMessageReactions(localStorage.token, chatId, message.id)) ?? [];
	// 	} catch (e) {
	// 		console.error('loadReactions failed:', chatId, message.id, e);
	// 		reactions = [];
	// 	}
	// };
	//
	// $: if (chatId && message?.id) {
	// 	loadReactions();
	// }
	//
	// const toggleReaction = async (name: string) => {
	// 	if (!chatId || !message.id) return;
	// 	const existing = reactions.find((r) => r.name === name);
	// 	const hasMyReaction = existing?.user_ids?.includes($user?.id);
	//
	// 	// Optimistic update
	// 	if (hasMyReaction) {
	// 		reactions = reactions
	// 			.map((r) =>
	// 				r.name === name
	// 					? { ...r, user_ids: r.user_ids.filter((id) => id !== $user?.id), count: r.count - 1 }
	// 					: r
	// 			)
	// 			.filter((r) => r.count > 0);
	// 	} else if (existing) {
	// 		reactions = reactions.map((r) =>
	// 			r.name === name
	// 				? { ...r, user_ids: [...r.user_ids, $user?.id], count: r.count + 1 }
	// 				: r
	// 		);
	// 	} else {
	// 		reactions = [...reactions, { name, user_ids: [$user?.id], count: 1 }];
	// 	}
	//
	// 	try {
	// 		const updated = hasMyReaction
	// 			? await removeChatMessageReaction(localStorage.token, chatId, message.id, name)
	// 			: await addChatMessageReaction(localStorage.token, chatId, message.id, name);
	// 		if (updated) reactions = updated;
	// 	} catch {
	// 		_reactionsLoadedFor = '';
	// 		await loadReactions();
	// 	}
	// };

	let model: MessageModel | null = null;
	$: model = findModelByIdentity($models, message.model) as unknown as MessageModel | null;
	$: modelAvatarSrc =
		(model as any)?.info?.meta?.profile_image_url ??
		(model as any)?.meta?.profile_image_url ??
		`${WEBUI_BASE_URL}/static/favicon.png`;

	// "用 X 重答": the other models the picker offers, so comparing answers keeps
	// them in this chat as versions instead of a new chat per model.
	$: regenerateModelOptions =
		readOnly || message?.discussion?.enabled === true
			? []
			: (($models ?? []) as any[]).filter(
					(candidate) =>
						candidate &&
						!(candidate?.info?.meta?.hidden ?? false) &&
						candidate !== (model as unknown) &&
						getModelSelectionId(candidate) !== `${message?.model ?? ''}`.trim()
				);
	const regenerateWithModel = (candidate: any) => {
		showRegenerateMenu = false;
		showMoreMenu = false;
		regenerateResponse(message, { modelId: getModelSelectionId(candidate) });
	};
	const regenerateModelName = (candidate: any) =>
		getModelDisplayParts(candidate).base || getModelChatDisplayName(candidate) || candidate?.id;

	// The version switcher names the model of the version on screen when the
	// versions come from different models.
	$: siblingModelLabel = (() => {
		const ids = new Set(
			(siblings ?? [])
				.map((id: string) => `${history?.messages?.[id]?.model ?? ''}`.trim())
				.filter(Boolean)
		);
		if (ids.size < 2) return '';
		const parts = model ? getModelDisplayParts(model as any) : null;
		return parts?.base || message?.modelName || `${message?.model ?? ''}`;
	})();
	$: stats = getStatsDisplay(message);

	// Speed / tokens / elapsed used to sit as a permanent line under the name. "Stats" in the
	// "More" menu toggles this inline row instead.
	let showStats = false;
	let showMoreMenu = false;
	let touchActions = false;
	onMount(() => {
		const query = window.matchMedia?.('(hover: none) and (pointer: coarse)');
		if (!query) return;
		const sync = () => (touchActions = query.matches);
		sync();
		query.addEventListener?.('change', sync);
		return () => query.removeEventListener?.('change', sync);
	});
	// 并排对比: inline when this question has several versions (re-answers or edited
	// questions), from 更多 whenever the chat has another answer to set it against.
	let showCompare = false;
	$: versionCount = message?.done ? branchAnswers(history, message.id).length : 0;
	$: canCompare = versionCount > 1 || (showMoreMenu && chatAnswers(history).length > 1);

	// 做成视频: this reply's question again in the video studio (prefilled, not started), with
	// the conversation up to here as background and a way back to this chat. Asking it another
	// way (精答 / 讨论 / 协作) is the composer's 方式, which answers in this chat.
	const handOffReplyToVideo = () => {
		showMoreMenu = false;
		handOff(
			typeof sessionStorage === 'undefined' ? null : sessionStorage,
			replyHandoff('video', { history, messageId: message.id, chatId, title: $chatTitle })
		);
		goto(HANDOFF_PATH.video);
	};

	// 记到日志: this reply, edited first, into today's log in the vault (admin: it is theirs).
	let journalEntry: Excerpt | null = null;
	$: journalable =
		$user?.role === 'admin' && bookmarkable && message?.done !== false && !!message?.content;
	const openJournalEntry = () => {
		showMoreMenu = false;
		journalEntry = {
			chatId,
			messageId: message.id,
			title: $chatTitle || '',
			content: excerptText(message.content, 'assistant').trim()
		};
	};

	const toggleStats = async () => {
		showStats = !showStats;
		if (!showStats) return;
		await tick();
		// The row appears under the toolbar; at the end of the thread that is behind the input box.
		document
			.getElementById(`message-stats-${message.id}`)
			?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
	};

	// 收藏: keep this reply (the 收藏 list in the user menu opens it again).
	$: bookmarkable = Boolean(
		chatId && !chatId.startsWith('local') && !$temporaryChatEnabled && !readOnly
	);
	$: bookmarked =
		$chatBookmarkIds.chatId === chatId && $chatBookmarkIds.ids.has(message?.id ?? '');
	let bookmarkBusy = false;

	const setBookmarked = (value: boolean) => {
		chatBookmarkIds.update((state) => {
			if (state.chatId !== chatId) return state;
			const ids = new Set(state.ids);
			if (value) ids.add(message.id);
			else ids.delete(message.id);
			return { chatId, ids };
		});
	};

	const toggleBookmark = async () => {
		if (bookmarkBusy || !bookmarkable || !message?.id) return;
		const next = !bookmarked;
		bookmarkBusy = true;
		setBookmarked(next);
		try {
			if (next) {
				await addBookmark(localStorage.token, chatId, message.id);
				bookmarksState.set('some');
				toast.success('已收藏，在用户菜单的「收藏」里找到它');
			} else {
				await removeBookmarkByMessage(localStorage.token, chatId, message.id);
				bookmarksState.set('unknown'); // the user menu asks again whether any is left
				toast.success('已取消收藏');
			}
		} catch (error) {
			setBookmarked(!next);
			toast.error(typeof error === 'string' && error ? error : '收藏没有成功，请稍后再试');
		} finally {
			bookmarkBusy = false;
		}
	};

	// 「生成 HTML 卡片」: a finished reply of a saved chat that has no card yet (nothing makes one on
	// its own any more; backend utils/message_card.py).
	$: canMakeCard = Boolean(
		bookmarkable &&
			message?.done &&
			!message?.error &&
			`${message?.content ?? ''}`.trim() &&
			!hasHtmlCard(message?.content)
	);
	// 「生成配图」: a finished result of 精答 / 讨论台 / 协作台 without its picture yet.
	$: pictureRun = ((message as any)?.answer_desk ?? (message as any)?.discussion_room ?? null) as any;
	$: teamReply = `${(history.messages?.[message?.parentId as string] as any)?.hermes_notice?.run_id ?? ''}`.startsWith(
		'team:'
	);
	$: picturable = Boolean(
		bookmarkable &&
			message?.done &&
			(pictureRun ? pictureRun.status === 'done' : teamReply) &&
			!['ready', 'generating'].includes(pictureRun?.illustration?.status ?? '') &&
			!`${message?.content ?? ''}`.includes('halo:illustration')
	);
	let pictureStarting = false;
	const makePicture = async () => {
		showMoreMenu = false;
		if (pictureStarting || !message?.id) return;
		pictureStarting = true;
		try {
			await generateMessagePicture(localStorage.token, chatId, message.id);
			toast.success('开始配图：先提炼要点再画，通常 1–3 分钟，画好后放在结果最上面');
		} catch (error) {
			toast.error(typeof error === 'string' && error ? error : '配图没能开始，请稍后再试');
		} finally {
			pictureStarting = false;
		}
	};

	// 「挑毛病」: a finished reply with something written in it (not a run's card, not a check itself).
	$: critique = (message as { critique?: { chat_id?: string } } | undefined)?.critique;
	$: critiquable = Boolean(
		bookmarkable &&
			message?.done &&
			!message?.error &&
			!modeDispatch &&
			!teamDispatchId &&
			`${message?.content ?? ''}`.trim()
	);
	let critiqueStarting = false;
	const startCritique = async () => {
		showMoreMenu = false;
		if (critiqueStarting || !message?.id) return;
		critiqueStarting = true;
		try {
			const out = await critiqueReply(localStorage.token, chatId, message.id, $socket?.id);
			const kept = history.messages[message.id];
			history.messages[message.id] = { ...kept, critique: { chat_id: out.chat_id } } as typeof kept;
			toast.success(out.deduplicated ? '已经在挑了，结果会发回这个对话' : '开始挑毛病：两个别家模型只找错误和遗漏，结果会发回这个对话');
		} catch (error) {
			toast.error((error as { message?: string })?.message || '没能开始，请稍后再试');
		} finally {
			critiqueStarting = false;
		}
	};

	// 36px touch targets (were 28px); the icons and the bar keep their look.
	const mobileActionButtonClass =
		'p-2.5 hover:bg-black/5 dark:hover:bg-white/5 rounded-xl dark:hover:text-white hover:text-black transition-all duration-200 active:scale-95';
	// Items of the "More" menu (phone and desktop).
	const menuItemClass =
		'flex items-center gap-3 px-3 py-2.5 text-sm rounded-xl cursor-pointer hover:bg-gray-50 dark:hover:bg-gray-800';

	const usageNumber = (value: unknown) => (typeof value === 'number' ? value.toLocaleString() : null);

	function usageDetailRows(usage: unknown): [string, string][] {
		if (!usage || typeof usage !== 'object') return [];
		const data = usage as Record<string, unknown>;
		const compDetails = (data.completion_tokens_details ?? data.output_tokens_details) as
			| Record<string, unknown>
			| null;
		const promptDetails = (data.prompt_tokens_details ?? data.input_tokens_details) as
			| Record<string, unknown>
			| null;
		const candidates: [string, string | null][] = [
			[tr('输入', 'Input'), usageNumber(data.prompt_tokens ?? data.input_tokens)],
			[tr('输出', 'Output'), usageNumber(data.completion_tokens ?? data.output_tokens)],
			[tr('推理', 'Reasoning'), usageNumber(compDetails?.reasoning_tokens)],
			[tr('缓存', 'Cached'), usageNumber(promptDetails?.cached_tokens)]
		];
		return candidates.filter((row): row is [string, string] => row[1] !== null);
	}
	const toDiscussionArray = (value: unknown) => (Array.isArray(value) ? value : []);
	const getDiscussionParticipantName = (participant: any): string =>
		`${participant?.name ?? participant?.id ?? ''}`.trim();
	$: discussionParticipants = toDiscussionArray(message?.discussion?.participants).filter(
		(participant) => getDiscussionParticipantName(participant)
	);

	const doRegenerate = () => {
		regenerateResponse(message);
		(model?.actions ?? []).forEach((action) => {
			dispatch('action', {
				id: action.id,
				event: { id: 'regenerate-response', data: { messageId: message.id } }
			});
		});
	};

	let edit = false;
	let editedContent = '';
	let editTextAreaElement: HTMLTextAreaElement;
	let contentRendererRef: any = null;
	let messageHeadings: HeadingItem[] = [];
	let isOutlineHostPointerActive = false;
	let hasOutlineHostFocusWithin = false;
	let isOutlineHostActive = false;
	const fallbackOutlineScrollVisibleStore = writable(false);
	const messageOutlineVisibilityContext =
		getContext<MessageOutlineVisibilityContext | undefined>('messageOutlineVisibility');
	const outlineScrollVisibleStore =
		messageOutlineVisibilityContext?.scrollVisibleStore ?? fallbackOutlineScrollVisibleStore;
	$: isOutlineHostActive = isOutlineHostPointerActive || hasOutlineHostFocusWithin;
	$: canShowMessageOutline =
		!edit && !$mobile && ($settings?.showMessageOutline ?? true) && messageHeadings.length >= 1;

	const handleOutlineHostFocusOut = (event: FocusEvent) => {
		const currentTarget = event.currentTarget as HTMLElement | null;
		const relatedTarget = event.relatedTarget as Node | null;

		if (currentTarget && relatedTarget && currentTarget.contains(relatedTarget)) {
			return;
		}

		hasOutlineHostFocusWithin = false;
	};

	let messageIndexEdit = false;

	let spokenCheckedKey = '';
	let hasSpoken = false;
	$: if (message?.done) {
		const content = message.content ?? '';
		const key = `${message.id}:${content.length}:${content.slice(-32)}`;
		if (key !== spokenCheckedKey) {
			spokenCheckedKey = key;
			hasSpoken = hasSpokenContent(content);
		}
	} else if (spokenCheckedKey) {
		spokenCheckedKey = '';
		hasSpoken = false;
	}
	$: canSpeakMessage =
		Boolean(message?.done) &&
		!readOnly &&
		($user?.role === 'admin' || ($user?.permissions?.chat?.tts ?? true)) &&
		hasSpoken;
	$: isSpeakingThisMessage =
		Boolean(message?.id) &&
		$speechState.id === message.id &&
		$speechState.status !== 'idle';

	const handleSpeechEnded = () => {
		if ($settings?.conversationMode) {
			document.getElementById('voice-input-button')?.click();
		}
	};

	const setInputText = (prompt: string) => {
		window.dispatchEvent(
			new CustomEvent('chat:set-input', {
				detail: { prompt }
			})
		);
	};

	const copyToClipboard = async (text) => {
		text = removeAllDetails(text);

		const res = await _copyToClipboard(text, resolveCopyFormattedPreference($settings));

		if (res) {
			toast.success($i18n.t('Copying to clipboard was successful!'));
		} else {
			toast.error($i18n.t('Failed to copy'));
		}
	};

	const toggleInlineCitations = async () => {
		const nextValue = !($settings?.showInlineCitations ?? true);
		const optimisticSettings = {
			...($settings ?? {}),
			showInlineCitations: nextValue
		};

		settings.set(optimisticSettings);

		if (!localStorage?.token) {
			return;
		}

		try {
			await saveUserSettingsPatch(localStorage.token, { showInlineCitations: nextValue });
		} catch (error) {
			settings.set(optimisticSettings);
			toast.error(tr('正文引用显示偏好保存失败', 'Failed to save inline citation preference.'));
		}
	};

	let preprocessedDetailsCache = [];

	function preprocessForEditing(content: string): string {
		// Replace <details>...</details> with unique ID placeholder
		const detailsBlocks = [];
		let i = 0;

		content = content.replace(/<details[\s\S]*?<\/details>/gi, (match) => {
			detailsBlocks.push(match);
			return `<details id="__DETAIL_${i++}__"/>`;
		});

		// Store original blocks in the editedContent or globally (see merging later)
		preprocessedDetailsCache = detailsBlocks;

		return content;
	}

	function postprocessAfterEditing(content: string): string {
		const restoredContent = content.replace(
			/<details id="__DETAIL_(\d+)__"\/>/g,
			(_, index) => preprocessedDetailsCache[parseInt(index)] || ''
		);

		return restoredContent;
	}

	const editMessageHandler = async () => {
		edit = true;

		editedContent = preprocessForEditing(message.content);

		await tick();

		editTextAreaElement.style.height = '';
		editTextAreaElement.style.height = `${editTextAreaElement.scrollHeight}px`;
	};

	const editMessageConfirmHandler = async () => {
		const messageContent = postprocessAfterEditing(editedContent ? editedContent : '');
		editMessage(message.id, messageContent, false);

		edit = false;
		editedContent = '';

		await tick();
	};

	const saveAsCopyHandler = async () => {
		const messageContent = postprocessAfterEditing(editedContent ? editedContent : '');

		editMessage(message.id, messageContent);

		edit = false;
		editedContent = '';

		await tick();
	};

	const cancelEditMessage = async () => {
		edit = false;
		editedContent = '';
		await tick();
	};

	const deleteMessageHandler = async () => {
		deleteMessage(message.id);
	};

	$: if (!edit) {
		(async () => {
			await tick();
		})();
	}

	function getStatsDisplay(
		msg: MessageType
	): { speed: string; tokens: string; elapsed: string } | null {
		if (!msg.done) return null;
		const usage = msg.usage as Record<string, unknown> | undefined;
		if (!usage) return null;

		let speed: string | null = null;
		let tokens: string | null = null;
		let elapsed: string | null = null;

		// — Tokens —
		const total = usage.total_tokens as number | undefined;
		const input = (usage.prompt_tokens ?? usage.input_tokens) as number | undefined;
		const output = (usage.completion_tokens ?? usage.output_tokens) as number | undefined;
		if (typeof total === 'number' && total > 0) {
			tokens = `${total}`;
		} else if (typeof input === 'number' && typeof output === 'number') {
			tokens = `${input + output}`;
		}

		// — Elapsed（Ollama: total_duration 纳秒 → 秒；否则用前端时间差）—
		if (typeof usage.total_duration === 'number' && (usage.total_duration as number) > 0) {
			elapsed = ((usage.total_duration as number) / 1e9).toFixed(2);
		} else if (msg.completedAt && msg.timestamp && msg.completedAt > msg.timestamp) {
			elapsed = (msg.completedAt - msg.timestamp).toFixed(2);
		}

		// — Speed（Ollama: response_token/s；否则 completion_tokens / elapsed）—
		if (typeof usage['response_token/s'] === 'number') {
			speed = (usage['response_token/s'] as number).toFixed(2);
		} else if (typeof output === 'number' && output > 0 && elapsed) {
			const sec = parseFloat(elapsed);
			if (sec > 0) speed = (output / sec).toFixed(2);
		}

		if (!speed && !tokens && !elapsed) return null;
		return { speed: speed ?? '', tokens: tokens ?? '', elapsed: elapsed ?? '' };
	}

	onMount(async () => {
		await tick();
		setupButtonsScroll();
	});
	// 派发方式「协作台」: this reply is a team's live card.
	$: autoRouteId = (message as any)?.auto_route?.id as string | undefined;
	// 自动分流 → Hermes: Hermes answers in this reply, so the routing strip goes above the answer.
	$: autoRouteAbove = (message as any)?.auto_route?.mode === 'hermes';
	$: teamDispatchId = ((message as any)?.team_dispatch?.team_id as string | undefined) ?? null;
	// 派发方式「精答」/「讨论」: this reply is the run's live card.
	$: modeDispatch = (() => {
		const value = (message as any)?.mode_dispatch;
		return value && (value.kind === 'answer' || value.kind === 'discuss') && typeof value.chat_id === 'string'
			? { kind: value.kind as 'answer' | 'discuss', chatId: value.chat_id as string }
			: null;
	})();
	// 视频工作台: this reply is making the video the workbench started (its card on top).
	$: videoTask = (message as any)?.video_task === true && !!chatId;
	// 星港: an answer being written here is a small fight under it (orbit/ReplyFight.svelte), unless
	// it is the card of something that has its own, or a task of this chat is fighting above the input.
	$: fightAllowed =
		$playOn &&
		!readOnly &&
		!!$user?.id &&
		!hasVisibleDiscussion &&
		!videoTask &&
		(!autoRouteId || autoRouteAbove) &&
		!teamDispatchId &&
		!modeDispatch &&
		!critique?.chat_id &&
		!hasImageGenerationStatus(messageImageGenerationStatuses) &&
		!$hermesBackgroundRuns.some((run) => run.chat_id === chatId);
	let foughtId = '';
	$: if (fightAllowed && message && !message.done && !message.error && Date.now() / 1000 - (message.timestamp ?? 0) < 3600)
		foughtId = message.id;
	// A runner's report under its notice line: the line above already says who finished and
	// how (its 详情 has the model, cost and turns), so the runner's two header lines are not
	// shown again. Copy and edit still use the whole content.
	$: parentMessage = history.messages?.[(message as any)?.parentId ?? ''];
	$: reportNotice = parseHermesRunNotice(parentMessage);
	// A 协作台 team's result: its link line becomes the buttons under it (TeamResultBar).
	$: teamResultId = reportNotice
		? (describeTeamNotice(reportNotice, parentMessage?.content)?.teamId ?? null)
		: null;
	// 星港: the crate this finished task brought lies under its report for a few days.
	$: crateReport =
		$playOn && !readOnly && $user?.role === 'admin' && reportNotice?.status === 'success' && message?.done !== false &&
		reportHasCrate(reportNotice.agent, message?.timestamp ?? 0)
			? { runId: reportNotice.runId, agent: reportNotice.agent, at: message.timestamp }
			: null;
	// Walk back past the synthetic HermesRunNotice to find the user's real request prompt for TaskBingo & CrossReview.
	$: runnerRequestPrompt = (() => {
		if (!reportNotice || !history?.messages) return '';
		let cursor = history.messages[(parentMessage as { parentId?: string } | undefined)?.parentId ?? ''];
		for (let depth = 0; depth < 4 && cursor; depth++) {
			if (cursor.role === 'user' && !parseHermesRunNotice(cursor)) {
				return String(cursor.content ?? '');
			}
			cursor = history.messages[cursor.parentId ?? ''];
		}
		return '';
	})();
	$: bingoReport =
		$playOn && !readOnly && !teamResultId && reportNotice?.status === 'success' && message?.done !== false && reportNotice.runId &&
		// what one asked for last week is settled by now
		Date.now() / 1000 - (message?.timestamp ?? 0) < 3 * 86400
			? { runId: reportNotice.runId, agent: reportNotice.agent, prompt: runnerRequestPrompt }
			: null;
	$: crossReviewInfo =
		$playOn && !readOnly && !teamResultId && reportNotice?.status === 'success' && message?.done !== false && reportNotice.runId
			? detectCrossReview({
					reviewerAgent: reportNotice.agent,
					reportText: renderedContent,
					promptText: runnerRequestPrompt,
					noticeText: parentMessage?.content
				})
			: null;
	$: teamReport = teamResultId ? splitTeamReport(message?.content, teamResultId) : null;
	$: renderedContent = teamReport
		? teamReport.body
		: (reportNotice && splitRunReport(message?.content, reportNotice.runId)?.body) ||
			message?.content;
	const selectComparedBranch = (targetId: string) => {
		const idx = Array.isArray(siblings) ? siblings.indexOf(targetId) : -1;
		if (idx >= 0) {
			gotoMessage(message, idx);
			return;
		}
		if (history?.messages?.[targetId]) {
			let leaf = targetId;
			while (history.messages[leaf]?.childrenIds?.length) {
				leaf = history.messages[leaf].childrenIds.at(-1);
			}
			history.currentId = leaf;
			updateChat?.();
		}
	};
</script>

{#if journalEntry}
	<ExcerptEditor excerpt={journalEntry} journal close={() => (journalEntry = null)} />
{/if}

{#if showCompare}
	<BranchCompare
		bind:show={showCompare}
		{history}
		messageId={message.id}
		onSelectBranch={readOnly ? null : selectComparedBranch}
	/>
{/if}



<!-- [REACTION_FEATURE] Commented out - reaction picker disabled for now
{#if showReactionPicker}
	<div class="fixed inset-0 z-40" on:click|stopPropagation={() => { showReactionPicker = false; }}></div>
	<div
		class="fixed z-50 bg-white dark:bg-gray-800 rounded-xl shadow-lg border border-gray-200 dark:border-gray-700 p-1.5 flex gap-0.5"
		style="top: {reactionPickerPos.top - 44}px; left: {reactionPickerPos.left}px;"
	>
		{#each QUICK_REACTIONS as name}
			<button
				class="p-1.5 hover:bg-gray-100 dark:hover:bg-gray-700 rounded-lg transition text-base leading-none"
				on:click|stopPropagation={() => {
					toggleReaction(name);
					showReactionPicker = false;
				}}
			>
				{#if $shortCodesToEmojis[name]}
					<img
						src="/assets/emojis/{$shortCodesToEmojis[name].toLowerCase()}.svg"
						alt={name}
						class="w-5 h-5"
					/>
				{:else}
					:{name}:
				{/if}
			</button>
		{/each}
	</div>
{/if}
-->

{#key message.id}
	<div
		class=" flex w-full message-{message.id} group/message relative"
		id="message-{message.id}"
		dir={$settings.chatDirection}
	>
		<!-- Phones show the avatar inline with the name instead, so the reply (and its HTML
		     card) gets the full width rather than sitting beside an empty avatar column. -->
		<div
			class={`max-sm:hidden shrink-0 ltr:mr-3 rtl:ml-3 relative z-10`}
		>
			<div
				class="halo-avatar relative flex"
				data-halo-live={!message.done && !message.error ? '' : undefined}
			>
					{#if blindLabel}
						<img
							src={artUrl('icon-mirror')}
							alt={blindLabel}
							class="size-8 rounded-full bg-amber-100 p-1 dark:bg-amber-900/40"
							data-halo-blind-avatar
						/>
					{:else}
						<ModelIcon
							src={modelAvatarSrc}
							alt="model profile"
							bare={true}
							className="size-8 rounded-full"
						/>
					{/if}
				<!-- Only while the reply is being generated, in the sidebar's "running" blue. -->
				{#if !message.done && !message.error}
					<div
						class="absolute -bottom-0.5 -right-0.5 size-2 translate-x-px -translate-y-px bg-blue-500 rounded-full ring-[1.5px] ring-white dark:ring-gray-900 animate-pulse"
						data-halo-generating-dot
					/>
				{/if}
			</div>
		</div>

		<div class="flex-auto w-0 sm:pl-1 relative z-10">
			<Name>
				<span
					class="halo-avatar halo-avatar--sm flex sm:hidden relative shrink-0 ltr:mr-1.5 rtl:ml-1.5"
					data-halo-inline-avatar
					data-halo-live={!message.done && !message.error ? '' : undefined}
				>
					{#if blindLabel}
						<img
							src={artUrl('icon-mirror')}
							alt=""
							class="size-6 rounded-full bg-amber-100 p-0.5 dark:bg-amber-900/40"
						/>
					{:else}
						<ModelIcon
							src={modelAvatarSrc}
							alt=""
							bare={true}
							className="size-6 rounded-full"
						/>
					{/if}
					{#if !message.done && !message.error}
						<span
							class="absolute -bottom-0.5 -right-0.5 size-1.5 translate-x-px -translate-y-px bg-blue-500 rounded-full ring-1 ring-white dark:ring-gray-900 animate-pulse"
							data-halo-generating-dot
						/>
					{/if}
				</span>
				{#if blindLabel}
					<span class="flex min-w-0 items-center gap-1.5" data-halo-blind-name>
						<span class="line-clamp-1 font-semibold text-amber-800 dark:text-amber-300">
							{blindLabel}
						</span>
						<span class="rounded-md bg-amber-100 px-1.5 py-0.5 text-2xs font-medium text-amber-900 dark:bg-amber-900/40 dark:text-amber-200">
							蒙眼比中
						</span>
					</span>
				{:else if hasVisibleDiscussion}
					<div class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
						<span class="line-clamp-1 text-black dark:text-white font-semibold">
							{tr('多模型讨论', 'Multi-model discussion')}
						</span>
						{#if discussionParticipants.length > 0}
							<span class="text-xs font-medium text-gray-500 dark:text-gray-500">
								{tr('共 {{count}} 个模型', '{{count}} models', {
									count: discussionParticipants.length
								})}
							</span>
						{/if}
					</div>
				{:else}
					{@const modelParts = model ? getModelDisplayParts(model) : null}
					<Tooltip
						content={modelParts?.full || message.modelName || message.model}
						placement="top-start"
					>
						<span class="flex min-w-0 items-baseline gap-1.5">
							<span class="line-clamp-1 text-[var(--sc-text,#131d33)] dark:text-white font-semibold">
								{modelParts?.base || message.modelName || message.model}
							</span>
							{#if modelParts?.connection}
								<span
									class="shrink-0 rounded-md border border-[var(--surface-border)] bg-[var(--sc-bg,#f5f6f9)] px-1.5 py-0.5 text-2xs font-medium text-[var(--sc-muted,#525e76)] dark:border-transparent dark:bg-transparent dark:px-0 dark:py-0 dark:text-gray-400"
									data-halo-model-connection="true"
								>
									{modelParts.connection}
								</span>
							{/if}
						</span>
					</Tooltip>
					{#if typeof message.usage?.upstream_model === 'string' && !message.model?.endsWith(message.usage.upstream_model)}
						<span
							class="min-w-0 max-w-[45%] truncate text-2xs text-gray-500 dark:text-gray-400"
							title={tr('上游回报型号', 'Reported model') + ' · ' + message.usage.upstream_model}
							data-halo-upstream-model
						>
							{message.usage.upstream_model}
						</span>
					{/if}
					{#if hermesReplyLabel}
						<Tooltip
							content={hermesReplyLabel.title.split('\n').join('<br>')}
							placement="top-start"
							className="flex min-w-0 shrink"
						>
							<span
								class="min-w-0 truncate self-center rounded-md px-1.5 py-0.5 text-2xs font-medium {hermesReplyLabel.fallback
									? 'bg-amber-50 text-amber-800 border border-amber-200 dark:border-transparent dark:bg-amber-900/30 dark:text-amber-300'
									: 'bg-[var(--sc-bg,#f5f6f9)] text-[var(--sc-muted,#525e76)] border border-[var(--surface-border)] dark:border-transparent dark:bg-gray-800 dark:text-gray-300'}"
								data-halo-hermes-reply-label
							>
								{hermesReplyLabel.label}
							</span>
						</Tooltip>
					{/if}
				{/if}

				{#if !message.done && !message.error && !showInitialThinkingIndicator && message.timestamp}
					<GenerationElapsed since={message.timestamp} />
				{/if}

				{#if message.timestamp}
					<div
						class=" self-center text-xs invisible group-hover/message:visible text-gray-500 dark:text-gray-400 font-medium first-letter:capitalize ml-0.5 translate-y-[1px]"
					>
						<Tooltip content={dayjs(message.timestamp * 1000).format('LLLL')}>
							<span class="line-clamp-1">{formatDate(message.timestamp * 1000)}</span>
						</Tooltip>
					</div>
				{/if}

				{#if message.editCount}
					<div
						class="self-center text-xs invisible group-hover/message:visible text-gray-500 dark:text-gray-500 ml-1 translate-y-[1px]"
					>
						<Tooltip
							content={message.lastEditAt
								? $i18n.t('Last edited') + ': ' + dayjs(message.lastEditAt * 1000).format('LLLL')
								: ''}
						>
							<span class="italic"
								>({$i18n.t('edited')} {message.editCount > 1 ? `×${message.editCount}` : ''})</span
							>
						</Tooltip>
					</div>
				{/if}
			</Name>

			{#if webSearchBadge}
				<div class="mt-1 ml-0.5">
					{#if webSearchBadge.state === 'skipped' && canRetryWithWebSearch}
						<button
							type="button"
							class="rounded-full transition hover:opacity-80 active:scale-95"
							title={tr('这条没有联网；点一下联网重答', 'Not searched; click to answer again with web search')}
							data-halo-web-search-retry
							on:click={() => regenerateResponse(message, { webSearch: true })}
						>
							<WebSearchBadge
								state="skipped"
								label={tr('未联网 · 联网重答', 'No web search · search and retry')}
							/>
						</button>
					{:else if webSearchDetails.length > 0 && webSearchBadge.state !== 'searching'}
						<button
							type="button"
							class="rounded-full transition hover:opacity-80"
							aria-expanded={showWebSearchDetails}
							title={tr('每个关键词用了哪个搜索、花了多久', 'Which search answered each keyword, and how long it took')}
							data-halo-web-search-details-toggle
							on:click={() => (showWebSearchDetails = !showWebSearchDetails)}
						>
							<WebSearchBadge state={webSearchBadge.state} label={webSearchBadgeLabel(webSearchBadge)} />
						</button>
						{#if showWebSearchDetails}
							<div
								class="mt-1.5 max-w-md rounded-xl border border-[var(--surface-border)] bg-[var(--sc-bg,#f5f6f9)] px-3 py-2 text-xs text-[var(--sc-text,#131d33)] dark:border-gray-700/60 dark:bg-gray-800/40 dark:text-gray-300"
								data-halo-web-search-details
							>
								{#each webSearchDetails as detail}
									<div class="flex items-baseline gap-2 py-0.5">
										<span class="min-w-0 flex-1 truncate" title={detail.query}>{detail.query}</span>
										{#if detail.error}
											<span class="shrink-0 text-red-600 dark:text-red-400" title={detail.error}>
												{tr('失败', 'failed')}
											</span>
										{:else}
											<span class="shrink-0 text-gray-500 dark:text-gray-400">
												{webSearchProviderNames(detail.providers) || tr('无来源', 'no source')}
											</span>
											<span class="shrink-0 tabular-nums text-gray-500 dark:text-gray-400">
												{tr('{{count}} 源', '{{count}} src', { count: Number(detail.count) || 0 })}
											</span>
										{/if}
										<span class="shrink-0 w-10 text-right tabular-nums text-gray-400 dark:text-gray-500">
											{webSearchSeconds(detail.elapsed_ms)}
										</span>
									</div>
								{/each}
							</div>
						{/if}
					{:else}
						<WebSearchBadge state={webSearchBadge.state} label={webSearchBadgeLabel(webSearchBadge)} />
					{/if}
				</div>
			{/if}

			{#if message.instruction}
				<div
					class="flex items-baseline gap-1.5 mt-1 ml-0.5 text-xs text-gray-500 dark:text-gray-500 italic"
				>
					<RefreshCw class="w-3.5 h-3.5 shrink-0 translate-y-[1px]" strokeWidth={1.5} />
					<span class="line-clamp-1">{message.instruction.replace(/^请/, '').replace(/^Please\s+/i, '')}</span>
				</div>
			{/if}

			<div
				data-halo-response-card="true"
				class="mt-1.5 -mx-2 w-[calc(100%+1rem)] px-1 py-0.5 sm:mx-0 sm:w-auto sm:px-1"
			>
				<div class="chat-{message.role} w-full min-w-full markdown-prose">
					<div>
						{#if message.content !== '' || renderableMessageError || hasVisibleMessageFiles || displayStatusHistory.length > 0}
							<!-- Only show status section when content is streaming (not during initial loading) -->
							{#if displayStatusHistory.length > 0}
								{@const status = displayStatusHistory.at(-1)}
								{#if !status?.hidden}
									<div class="status-description flex items-center gap-2 py-0.5">
										{#if status?.done === false}
											<div class="">
												<Spinner className="size-4" />
											</div>
										{/if}

										{#if status?.action === 'web_search'}
											<WebSearchResults {status}>
												<div class="flex flex-col justify-center -space-y-0.5">
													<div
														class="{status?.done === false
															? 'shimmer'
															: ''} text-base line-clamp-1 text-wrap"
													>
														<!-- $i18n.t("Generating search query") -->
														<!-- $i18n.t("No search query generated") -->

														<!-- $i18n.t('Searched {{count}} sites') -->
																{#if status?.description?.includes('{{count}}')}
															{$i18n.t(status?.description, {
																count: status?.count ?? status?.urls?.length ?? 0,
																failed: status?.failed ?? 0,
																total: status?.total,
																searchQuery: status?.query
															})}
														{:else if status?.description === 'No search query generated'}
															{$i18n.t('No search query generated')}
														{:else if status?.description === 'Generating search query'}
															{$i18n.t('Generating search query')}
														{:else}
															{$i18n.t(status?.description, {
																count: status?.count,
																failed: status?.failed ?? 0,
																total: status?.total,
																searchQuery: status?.query
															})}
														{/if}
													</div>
												</div>
											</WebSearchResults>
										{:else if status?.action === 'hermes_interim'}
											<!-- The model's own words: shown as they are, not looked up as a translation key. -->
											<div class="flex flex-col justify-center -space-y-0.5">
												<div
													class="{status?.done === false
														? 'shimmer'
														: ''} text-gray-600 dark:text-gray-400 text-base line-clamp-1 text-wrap"
													data-halo-hermes-interim
												>
													{status?.description}
												</div>
											</div>
										{:else if status?.action === 'knowledge_search'}
											<div class="flex flex-col justify-center -space-y-0.5">
												<div
													class="{status?.done === false
														? 'shimmer'
														: ''} text-gray-600 dark:text-gray-400 text-base line-clamp-1 text-wrap"
												>
													{$i18n.t(`Searching Knowledge for "{{searchQuery}}"`, {
														searchQuery: status.query
													})}
												</div>
											</div>
										{:else if status?.action === 'native_tool_fallback'}
											<div
												class="flex items-center gap-1.5 px-2 py-1 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60"
											>
												<svg
													xmlns="http://www.w3.org/2000/svg"
													viewBox="0 0 20 20"
													fill="currentColor"
													class="size-4 text-amber-600 dark:text-amber-400 flex-shrink-0"
												>
													<path
														fill-rule="evenodd"
														d="M8.485 2.495c.673-1.167 2.357-1.167 3.03 0l6.28 10.875c.673 1.167-.17 2.625-1.516 2.625H3.72c-1.347 0-2.189-1.458-1.515-2.625L8.485 2.495zM10 6a.75.75 0 01.75.75v3.5a.75.75 0 01-1.5 0v-3.5A.75.75 0 0110 6zm0 9a1 1 0 100-2 1 1 0 000 2z"
														clip-rule="evenodd"
													/>
												</svg>
												<div class="text-amber-700 dark:text-amber-300 text-sm font-medium">
													{status?.description}
												</div>
											</div>
										{:else}
											<div class="flex flex-col justify-center -space-y-0.5">
												<div
													class="{status?.done === false
														? 'shimmer'
														: ''} text-gray-600 dark:text-gray-400 text-base line-clamp-1 text-wrap"
												>
													<!-- $i18n.t(`Searching "{{searchQuery}}"`) -->
											{#if status?.description?.includes('{{searchQuery}}')}
														{$i18n.t(status?.description, {
															searchQuery: status?.query
														})}
													{:else if status?.description === 'No search query generated'}
														{$i18n.t('No search query generated')}
													{:else if status?.description === 'Generating search query'}
														{$i18n.t('Generating search query')}
													{:else}
														{$i18n.t(status?.description, {
															count: status?.count,
															failed: status?.failed ?? 0,
															total: status?.total,
															searchQuery: status?.query
														})}
													{/if}
												</div>
											</div>
										{/if}
									</div>
								{/if}
							{/if}
						{/if}

						{#if showImageGenerationResultGrid}
							<!-- the image studio's render slots (starcore RenderBay), in the image's console when the
							     reply carries the task's own statuses -->
							<ImageGenerationRun
								items={imageGenerationResultSlots.map((file) =>
									file?.type === 'image' && file.url
										? { state: 'ready', file }
										: file
											? { state: 'failed', file, error: imageGenerationErrorText(file) }
											: { state: 'rendering' }
								)}
								statuses={messageImageGenerationStatuses}
								live={!message?.done}
								messageId={message?.id ?? ''}
								model={message?.model ?? ''}
								prompt={imagePrompt}
								startedAt={message?.timestamp ?? null}
								label={tr('图片生成结果', 'Image generation results')}
							>
								<svelte:fragment slot="cell" let:item let:index>
									<Image
										src={item.file.url}
										alt={`${tr('第 {{index}} 张', 'Image {{index}}', {
											index: imageGenerationSlotNumber(item.file, index)
										})}`}
										className="outline-hidden focus:outline-hidden"
										imageClassName="!my-0"
										previewActions={generatedImagePreviewActions(item.file)}
									/>
								</svelte:fragment>
								<svelte:fragment slot="actions" let:item>
									{#if canHandOffImage(item.file?.url)}
										<ImageHandoffActions bare url={item.file.url} name={item.file.name ?? ''} prompt={imagePrompt} />
									{/if}
								</svelte:fragment>
								<svelte:fragment slot="footer">
									{#if imageGenerationFailedFile && message?.done && !readOnly}
										<div class="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs" data-image-retry-row>
											{#if imageGenerationFailureHint}
												<span class="text-gray-600 dark:text-gray-300">{imageGenerationFailureHint}</span>
											{/if}
											<div class="flex flex-wrap items-center gap-1.5">
												<button
													type="button"
													class="rounded-lg border border-gray-200 px-2.5 py-1 font-medium text-gray-700 transition hover:bg-gray-50 dark:border-gray-700 dark:text-gray-200 dark:hover:bg-gray-850"
													data-image-retry
													on:click={() => regenerateResponse(message)}
												>
													{tr('重试', 'Retry')}
												</button>
												{#if imageRetryWithoutReferences}
													<button
														type="button"
														class="rounded-lg border border-gray-200 px-2.5 py-1 font-medium text-gray-700 transition hover:bg-gray-50 dark:border-gray-700 dark:text-gray-200 dark:hover:bg-gray-850"
														data-image-retry-without-references
														on:click={() => regenerateResponse(message, { withoutImageReferences: true })}
													>
														{tr('不带参考图重试', 'Retry without the reference image')}
													</button>
												{/if}
											</div>
										</div>
									{/if}
								</svelte:fragment>
							</ImageGenerationRun>
						{/if}

						{#if message.done && message.files?.length}
							<GeneratedDownloads files={message.files} content={renderedContent ?? ''} />
						{/if}

						{#if otherVisibleMessageFiles.filter((f) => f.type === 'image').length > 0}
							<div class="my-1 flex overflow-x-auto gap-2 flex-wrap">
								{#each otherVisibleMessageFiles as file}
									<div>
										{#if file.type === 'image'}
											<div class="halo-image-card relative">
												<Image
													src={file.url}
													alt={message.content}
													className="outline-hidden focus:outline-hidden"
													imageClassName="rounded-lg chat-message-image"
													previewActions={generatedImagePreviewActions(file)}
												/>
												{#if canHandOffImage(file.url)}
													<ImageHandoffActions url={file.url} name={file.name ?? ''} prompt={imagePrompt} />
												{/if}
											</div>
										{:else}
											<FileItem
												item={file}
												url={file.url}
												name={file.name}
												type={file.type}
												size={file?.size}
												colorClassName="bg-white dark:bg-gray-850 "
											/>
										{/if}
									</div>
								{/each}
							</div>
						{/if}

						{#if edit === true}
							<div class="w-full bg-gray-50 dark:bg-gray-800 rounded-3xl px-5 py-3 my-2">
								<textarea
									id="message-edit-{message.id}"
									bind:this={editTextAreaElement}
									class=" bg-transparent outline-hidden w-full resize-none"
									bind:value={editedContent}
									on:input={(e) => {
										e.target.style.height = '';
										e.target.style.height = `${e.target.scrollHeight}px`;
									}}
									on:keydown={(e) => {
										if (e.key === 'Escape') {
											document.getElementById('close-edit-message-button')?.click();
										}

										const isCmdOrCtrlPressed = e.metaKey || e.ctrlKey;
										const isEnterPressed = e.key === 'Enter';

										if (isCmdOrCtrlPressed && isEnterPressed) {
											document.getElementById('confirm-edit-message-button')?.click();
										}
									}}
								/>

								<div class=" mt-2 mb-1 flex justify-between text-sm font-medium">
									<div>
										<button
											id="save-new-message-button"
											class=" px-4 py-2 bg-gray-50 hover:bg-gray-100 dark:bg-gray-800 dark:hover:bg-gray-700 border border-gray-100 dark:border-gray-700 text-gray-700 dark:text-gray-200 transition rounded-3xl"
											on:click={() => {
												saveAsCopyHandler();
											}}
										>
											{$i18n.t('Save As Copy')}
										</button>
									</div>

									<div class="flex space-x-1.5">
										<button
											id="close-edit-message-button"
											class="px-4 py-2 bg-white dark:bg-gray-900 hover:bg-gray-100 text-gray-800 dark:text-gray-100 transition rounded-3xl"
											on:click={() => {
												cancelEditMessage();
											}}
										>
											{$i18n.t('Cancel')}
										</button>

										<button
											id="confirm-edit-message-button"
											class="px-4 py-2 bg-[var(--halo-action,#1f3f8f)] hover:bg-[var(--halo-action-hover,#16306f)] text-white dark:bg-white dark:hover:bg-gray-100 dark:text-gray-800 transition rounded-[var(--sc-radius-control,10px)] dark:rounded-3xl"
											on:click={() => {
												editMessageConfirmHandler();
											}}
										>
											{$i18n.t('Save')}
										</button>
									</div>
								</div>
							</div>
						{:else}
							<div
								class="relative min-w-0 flex-1 overflow-visible message-outline-host {canShowMessageOutline
									? 'message-outline-host-active'
									: ''}"
								on:pointerenter={() => {
									isOutlineHostPointerActive = true;
								}}
								on:pointerleave={() => {
									isOutlineHostPointerActive = false;
								}}
								on:focusin={() => {
									hasOutlineHostFocusWithin = true;
								}}
								on:focusout={handleOutlineHostFocusOut}
							>
								{#if canShowMessageOutline}
									<MessageOutline
										headings={messageHeadings}
										visible={$outlineScrollVisibleStore && isOutlineHostActive}
										onSelect={(heading) => {
											messageOutlineVisibilityContext?.reveal?.();
											contentRendererRef?.scrollToHeading?.(heading.id);
										}}
									/>
								{/if}

								<div class="message-outline-body">
									<div
										class="w-full flex flex-col relative {!message.done ? 'streaming-fade' : ''}"
										id="response-content-container"
									>
										{#if hasVisibleDiscussion}
											<DiscussionPanel discussion={message.discussion} />
										{/if}
										{#if videoTask}
											<VideoTaskChatCard
												{chatId}
												messageId={message.id}
												refreshKey={`${history?.currentId ?? ''}:${message.done ? 1 : 0}`}
											/>
										{/if}
										{#if autoRouteId && autoRouteAbove}
											<AutoDispatchCard id={autoRouteId} {history} />
										{/if}

										{#if showImageGenerationPlaceholder}
											<div class="select-none" aria-live="polite">
												<ImageGenerationRun
													items={pendingImageGenerationSlots.map(() => ({ state: 'rendering' }))}
													statuses={messageImageGenerationStatuses}
													live
													messageId={message?.id ?? ''}
													model={message?.model ?? ''}
													prompt={imagePrompt}
													startedAt={message?.timestamp ?? null}
												/>
											</div>
										{:else if showInitialThinkingIndicator}
											<!-- Keep the waiting indicator visible even before backend status steps arrive -->
											<ThinkingIndicator
												statusHistory={displayStatusHistory}
												messageTimestamp={message.timestamp}
											/>
										{/if}

										{#if message.content === '' && message.done && !renderableMessageError && !hasVisibleMessageFiles}
											{#if message.stopped || message.stoppedByUser}
												<div
													class="status-description flex items-center gap-1.5 py-1 text-xsm leading-5 text-gray-600 dark:text-gray-400"
												>
													{$i18n.t('Response stopped.')}
												</div>
											{:else}
												<!-- Empty response: model returned 0 tokens without error -->
												<Error
													content={$i18n.t(
														'Model returned an empty response. Try resending or switching models.'
													)}
												/>
											{/if}
										{:else if message.content && message.error !== true}
											<!-- always show message contents even if there's an error -->
											<!-- unless message.error === true which is legacy error handling, where the error message is stored in message.content -->
											<ContentRenderer
												bind:this={contentRendererRef}
												bind:headings={messageHeadings}
												id={message.id}
												{history}
												content={renderedContent}
												streaming={!message.done}
												{isLastMessage}
												generatedFiles={message.files ?? []}
												forceExpand={forceExpandContent}
												sources={message.sources}
												floatingButtons={message?.done &&
													!readOnly &&
													($settings?.showFloatingActionButtons ?? true)}
												actions={$settings?.floatingActionButtons ?? []}
												save={!readOnly}
												{model}
												onTaskClick={async (e) => {
													console.log(e);
												}}
												onSourceClick={async (_id, idx, claim = '') => {
													citationsRef?.openCitationByIndex?.(idx, claim);
												}}
												onAddMessages={({ modelId, parentId, messages }) => {
													addMessages({ modelId, parentId, messages });
												}}
												on:update={(e) => {
													const { raw, oldContent, newContent } = e.detail;

													history.messages[message.id].content = history.messages[
														message.id
													].content.replace(raw, raw.replace(oldContent, newContent));

													updateChat();
												}}
												on:select={(e) => {
													const { type, content } = e.detail;

													if (type === 'explain') {
														submitMessage(
															message.id,
															`Explain this section to me in more detail\n\n\`\`\`\n${content}\n\`\`\``
														);
													} else if (type === 'ask') {
														const input = e.detail?.input ?? '';
														submitMessage(
															message.id,
															`\`\`\`\n${content}\n\`\`\`\n${input}`
														);
													}
												}}
											/>
										{/if}

										{#if autoRouteId && !autoRouteAbove}
											<AutoDispatchCard id={autoRouteId} {history} />
										{/if}
										{#if teamDispatchId}
											<TeamChatCard teamId={teamDispatchId} {history} />
										{/if}
										{#if modeDispatch}
											<ModeDispatchCard kind={modeDispatch.kind} chatId={modeDispatch.chatId} {history} />
										{/if}
										{#if critique?.chat_id && !modeDispatch}
											<ModeDispatchCard kind="discuss" chatId={critique.chat_id} {history} />
										{/if}
										{#if teamResultId && message?.done !== false}
											<TeamResultBar teamId={teamResultId} />
										{/if}
										{#if crateReport && $user?.id}
											{#await import('$lib/components/orbit/ReportCrate.svelte') then { default: ReportCrate }}
												<ReportCrate {...crateReport} owner={$user.id} />
											{:catch}<!-- an old page after an update -->{/await}
										{/if}
										{#if crossReviewInfo && reportNotice?.runId && $user?.id}
											{#await import('$lib/components/orbit/ReviewVerdictBar.svelte') then { default: ReviewVerdictBar }}
												<ReviewVerdictBar runId={reportNotice.runId} info={crossReviewInfo} owner={$user.id} />
											{:catch}<!-- an old page after an update -->{/await}
										{/if}
										{#if bingoReport && $user?.id}
											{#await import('$lib/components/orbit/TaskBingo.svelte') then { default: TaskBingo }}
												<TaskBingo
													runId={bingoReport.runId}
													agent={bingoReport.agent}
													{chatId}
													owner={$user.id}
													prompt={bingoReport.prompt}
													reportText={renderedContent ?? ''}
													messageElementId={`message-${message.id}`}
												/>
											{:catch}<!-- an old page after an update -->{/await}
										{/if}

										{#if showContinuationIndicator}
											<div
												class="status-description flex items-center gap-1.5 py-1 text-xsm leading-5 text-gray-600 dark:text-gray-400"
											>
												<Spinner className="size-3.5" />
												<span class="shimmer">
													{hasVisibleAssistantOutput
														? $i18n.t('Continuing response...')
														: $i18n.t('Waiting for model response')}
												</span>
											</div>
										{/if}
										{#if fightAllowed && foughtId === message.id}
											{#await import('$lib/components/orbit/ReplyFight.svelte') then { default: ReplyFight }}
												<ReplyFight
													id={message.id}
													model={message.model ?? ''}
													name={(model && getModelDisplayParts(model).base) || message.modelName || ''}
													content={message.content}
													statuses={message.statusHistory}
													since={message.timestamp ?? null}
													done={!!message.done}
													failed={!!message.error || !!message.stopped || !!message.stoppedByUser}
												/>
											{:catch}<!-- an old page after an update -->{/await}
										{/if}

										{#if renderableMessageError}
											<Error
												content={renderableMessageError === true
													? message.content
													: renderableMessageError}
											/>
											{#if !hermesRecovery && isLastMessage && message?.done && !readOnly}
												<!-- The card suggests retrying or switching models: the keys to do it sit right here,
												     not behind the toolbar's regenerate menu. -->
												<div class="-mt-1 mb-2 flex flex-wrap items-center gap-1.5" data-halo-error-retry>
													<button
														type="button"
														class="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-white px-2.5 py-1 text-xs font-medium text-red-700 transition hover:bg-red-50 dark:border-red-800/40 dark:bg-transparent dark:text-red-200 dark:hover:bg-red-950/40"
														on:click={() => regenerateResponse(message)}
													>
														<RefreshCw class="size-3.5" strokeWidth={2} />
														{tr('重试', 'Retry')}
													</button>
													{#each regenerateModelOptions.slice(0, 2) as candidate (getModelSelectionId(candidate))}
														<button
															type="button"
															class="inline-flex max-w-[12rem] items-center gap-1 rounded-lg border border-gray-200 px-2.5 py-1 text-xs text-gray-700 transition hover:bg-gray-50 dark:border-gray-700 dark:text-gray-200 dark:hover:bg-gray-800"
															data-halo-error-switch={getModelSelectionId(candidate)}
															on:click={() => regenerateWithModel(candidate)}
														>
															<span class="truncate">{tr('换成 {{name}}', 'Use {{name}}', { name: regenerateModelName(candidate) })}</span>
														</button>
													{/each}
												</div>
											{/if}
											{#if hermesRecovery}
												<HermesErrorRecovery
													usedModel={hermesUsedModel}
													errorText={typeof message.error === 'string'
														? message.error
														: (message.error?.content ?? '')}
													messageId={message.id}
													onContinue={() => {
														noticeHermesDownOnSend();
														submitMessage(message.id, '继续');
													}}
													onRetryWithModel={(choice) =>
														regenerateResponse(message, { hermesModel: choice })}
												/>
											{/if}
										{/if}

										{#if message.code_executions}
											<CodeExecutions codeExecutions={message.code_executions} />
										{/if}
									</div>

									<div
										class="message-outline-toolbar-row mt-2 flex flex-wrap items-end gap-3 pt-1"
									>
						{#if (message?.sources || message?.citations) && (model?.info?.meta?.capabilities?.citations ?? true)}
							<div class="flex shrink-0 items-center gap-2">
								<Tooltip
									content={($settings?.showInlineCitations ?? true)
										? tr('隐藏正文引用标签', 'Hide inline citations')
										: tr('显示正文引用标签', 'Show inline citations')}
									placement="bottom"
								>
									<button
										type="button"
										aria-label={($settings?.showInlineCitations ?? true)
											? tr('隐藏正文引用标签', 'Hide inline citations')
											: tr('显示正文引用标签', 'Show inline citations')}
										class="flex h-[36px] w-[36px] shrink-0 items-center justify-center rounded-lg text-gray-600 transition-all duration-200 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-800"
										on:click={toggleInlineCitations}
									>
										{#if $settings?.showInlineCitations ?? true}
											<EyeOff class="size-3.5 shrink-0" strokeWidth={2.25} />
										{:else}
											<Eye class="size-3.5 shrink-0" strokeWidth={2.25} />
										{/if}
									</button>
								</Tooltip>
								<Citations
									bind:this={citationsRef}
									id={message?.id}
									sources={message?.sources ?? message?.citations}
								/>
							</div>
						{/if}
						{#if ($mobile || touchActions) && message.done}
							<!-- Phone: copy + regenerate stay inline, everything else folds into "More". Always
							     visible because touch has no hover. -->
							<div
								class="flex items-center gap-0.5 buttons text-gray-600 dark:text-gray-300 px-0.5 h-10 w-fit min-w-0 max-w-full toolbar-appear"
								data-halo-mobile-actions="true"
							>
								{#if siblings.length > 1}
									<div class="flex self-center min-w-fit" dir="ltr">
										<button
											type="button"
											class="self-center p-2 hover:bg-black/5 dark:hover:bg-white/5 rounded-lg transition-all duration-200 active:scale-95"
											aria-label={tr('上一条回复', 'Previous response')}
											on:click={() => {
												showPreviousMessage(message);
											}}
										>
											<ChevronLeft class="size-3.5" strokeWidth={2.5} />
										</button>
										<div
											class="text-xs tracking-wider font-medium self-center text-gray-500 dark:text-gray-300 min-w-fit tabular-nums"
										>
											{siblings.indexOf(message.id) + 1}/{siblings.length}
										</div>
										{#if siblingModelLabel}
											<div
												class="self-center max-w-[6rem] truncate text-2xs font-medium text-gray-500 dark:text-gray-500"
												data-halo-sibling-model
											>
												{siblingModelLabel}
											</div>
										{/if}
										<button
											type="button"
											class="self-center p-2 hover:bg-black/5 dark:hover:bg-white/5 rounded-lg transition-all duration-200 active:scale-95"
											aria-label={tr('下一条回复', 'Next response')}
											on:click={() => {
												showNextMessage(message);
											}}
										>
											<ChevronRight class="size-3.5" strokeWidth={2.5} />
										</button>
									</div>
									<div class="w-px h-4 bg-gray-300/40 dark:bg-gray-600/40 mx-0.5 self-center"></div>
								{/if}
								{#if versionCount > 1}
									<button
										type="button"
										class={mobileActionButtonClass}
										aria-label="并排对比"
										data-halo-branch-compare
										on:click={() => (showCompare = true)}
									>
										<Columns2 class="size-4" strokeWidth={2} />
									</button>
								{/if}

								<button
									type="button"
									class="{mobileActionButtonClass} copy-response-button"
									aria-label={$i18n.t('Copy')}
									on:click={() => {
										copyToClipboard(message.content);
									}}
								>
									<Copy class="w-4 h-4" strokeWidth={2} />
								</button>

								{#if canSpeakMessage}
									<SpeakButton
										id="speak-button-{message.id}"
										speechId={message.id}
										content={message.content}
										model={message.model}
										iconOnly={true}
										iconClassName="w-4 h-4"
										className="{mobileActionButtonClass} min-w-10 min-h-10 inline-flex items-center justify-center {isSpeakingThisMessage
											? 'text-primary-600 dark:text-primary-400'
											: ''}"
										onEnded={handleSpeechEnded}
									/>
								{/if}

								{#if canMakeCard}
									<HtmlCardButton {chatId} {message} buttonClass={mobileActionButtonClass} />
								{/if}

								{#if bookmarked}
									<button
										type="button"
										class="{mobileActionButtonClass} text-amber-600 dark:text-amber-400"
										aria-label="取消收藏"
										data-halo-bookmarked
										on:click={toggleBookmark}
									>
										<BookmarkIcon class="w-4 h-4" strokeWidth={2} fill="currentColor" />
									</button>
								{/if}

								{#if !readOnly}
									<button
										type="button"
										class="{mobileActionButtonClass} regenerate-response-button"
										aria-label={$i18n.t('Regenerate')}
										on:click={() => {
											doRegenerate();
										}}
									>
										<RefreshCw class="w-4 h-4" strokeWidth={2} />
									</button>
								{/if}

								<Dropdown bind:show={showMoreMenu} side="top" align="end">
									<button
										type="button"
										class={mobileActionButtonClass}
										aria-label={$i18n.t('More')}
										aria-haspopup="menu"
										aria-expanded={showMoreMenu}
									>
										<EllipsisHorizontal className="size-4" strokeWidth="2" />
									</button>

									<div slot="content">
										<DropdownMenu.Content
											class="w-52 max-h-[min(34rem,75dvh)] overflow-y-auto scrollbar-hidden rounded-2xl px-1.5 py-1.5 border border-gray-300/30 dark:border-gray-700/50 z-50 bg-white dark:bg-gray-850 dark:text-white shadow-lg"
											sideOffset={8}
											side="top"
											align="end"
											transition={flyAndScale}
										>
											{#if !readOnly && ($user?.role === 'user' ? ($user?.permissions?.chat?.edit ?? true) : true)}
												<DropdownMenu.Item
													class={menuItemClass}
													on:click={() => {
														showMoreMenu = false;
														editMessageHandler();
													}}
												>
													<PencilLine class="w-4 h-4 shrink-0" strokeWidth={1.75} />
													<span>{$i18n.t('Edit')}</span>
												</DropdownMenu.Item>
											{/if}

											{#if !readOnly && branchSupported}
												<DropdownMenu.Item
													class="{menuItemClass} {isBranching ? 'opacity-50' : ''}"
													disabled={isBranching}
													on:click={() => {
														showMoreMenu = false;
														onBranchMessage(message.id);
													}}
												>
													<GitBranchPlus class="w-4 h-4 shrink-0" strokeWidth={1.75} />
													<span>{branchTooltip}</span>
												</DropdownMenu.Item>
											{/if}

											{#if canCompare}
												<DropdownMenu.Item
													class={menuItemClass}
													data-halo-compare-menu
													on:click={() => {
														showMoreMenu = false;
														showCompare = true;
													}}
												>
													<Columns2 class="w-4 h-4 shrink-0" strokeWidth={1.75} />
													<span>并排对比</span>
												</DropdownMenu.Item>
											{/if}

											{#if critiquable}
												<DropdownMenu.Item
													class="{menuItemClass} {critiqueStarting ? 'opacity-50' : ''}"
													disabled={critiqueStarting}
													data-halo-critique
													on:click={startCritique}
												>
													<SearchCheck class="w-4 h-4 shrink-0" strokeWidth={1.75} />
													<span>挑毛病</span>
												</DropdownMenu.Item>
											{/if}

											{#if picturable}
												<DropdownMenu.Item
													class="{menuItemClass} {pictureStarting ? 'opacity-50' : ''}"
													disabled={pictureStarting}
													data-halo-make-picture
													on:click={makePicture}
												>
													<ImagePlus class="w-4 h-4 shrink-0" strokeWidth={1.75} />
													<span>生成配图</span>
												</DropdownMenu.Item>
											{/if}

											{#if bookmarkable}
												<DropdownMenu.Item
													class="{menuItemClass} {bookmarkBusy ? 'opacity-50' : ''}"
													disabled={bookmarkBusy}
													data-halo-bookmark-toggle
													on:click={() => {
														showMoreMenu = false;
														toggleBookmark();
													}}
												>
													<BookmarkIcon
														class="w-4 h-4 shrink-0"
														strokeWidth={1.75}
														fill={bookmarked ? 'currentColor' : 'none'}
													/>
													<span>{bookmarked ? '取消收藏' : '收藏'}</span>
												</DropdownMenu.Item>
											{/if}

											{#if journalable}
												<DropdownMenu.Item class={menuItemClass} data-halo-journal-menu on:click={openJournalEntry}>
													<NotebookPen class="w-4 h-4 shrink-0" strokeWidth={1.75} />
													<span>记到日志</span>
												</DropdownMenu.Item>
											{/if}

											{#if message.usage}
												<DropdownMenu.Item
													class={menuItemClass}
													on:click={() => {
														showMoreMenu = false;
														void toggleStats();
													}}
												>
													<Info class="w-4 h-4 shrink-0" strokeWidth={1.75} />
													<span>{showStats ? tr('隐藏统计信息', 'Hide stats') : tr('统计信息', 'Stats')}</span>
												</DropdownMenu.Item>
											{/if}

											{#if !readOnly}
												{#if isLastMessage}
													<DropdownMenu.Item
														class={menuItemClass}
														on:click={() => {
															showMoreMenu = false;
															continueResponse();
														}}
													>
														<PlayCircle class="w-4 h-4 shrink-0" strokeWidth={1.75} />
														<span>{$i18n.t('Continue Response')}</span>
													</DropdownMenu.Item>

													{#each model?.actions ?? [] as action}
														<DropdownMenu.Item
															class={menuItemClass}
															on:click={() => {
																showMoreMenu = false;
																actionMessage(action.id, message);
															}}
														>
															<Sparkles strokeWidth="2.1" className="size-4 shrink-0" />
															<span>{action.name}</span>
														</DropdownMenu.Item>
													{/each}
												{/if}

												{#if message?.parentId}
													<hr class="border-black/5 dark:border-white/5 my-0.5" />
													<DropdownMenu.Item
														class={menuItemClass}
														data-halo-reply-handoff="video"
														on:click={handOffReplyToVideo}
													>
														<SidebarModeIcon mode="video" className="w-4 h-4 shrink-0 text-fuchsia-600 dark:text-fuchsia-400" />
														<span>{tr('做成视频', 'Make a video')}</span>
													</DropdownMenu.Item>
												{/if}

												{#if regenerateModelOptions.length > 0}
													<hr class="border-black/5 dark:border-white/5 my-0.5" />
													<div
														class="px-3 pt-1.5 pb-0.5 text-2xs font-medium text-gray-500 dark:text-gray-500"
													>
														{tr('换个模型重答', 'Answer with another model')}
													</div>
													{#each regenerateModelOptions as candidate (getModelSelectionId(candidate))}
														<DropdownMenu.Item
															class={menuItemClass}
															data-halo-regenerate-model={getModelSelectionId(candidate)}
															on:click={() => regenerateWithModel(candidate)}
														>
															<ModelIcon
																src={candidate?.info?.meta?.profile_image_url ??
																	candidate?.meta?.profile_image_url ??
																	`${WEBUI_BASE_URL}/static/favicon.png`}
																alt=""
																bare={true}
																className="size-4 shrink-0 rounded"
															/>
															<span class="truncate">{regenerateModelName(candidate)}</span>
														</DropdownMenu.Item>
													{/each}
												{/if}

												<hr class="border-black/5 dark:border-white/5 my-0.5" />

												<DropdownMenu.Item
													class="{menuItemClass} text-red-600 dark:text-red-400"
													on:click={() => {
														showMoreMenu = false;
														deleteMessageHandler();
													}}
												>
													<Trash2 class="w-4 h-4 shrink-0" strokeWidth={1.75} />
													<span>{$i18n.t('Delete')}</span>
												</DropdownMenu.Item>
											{/if}
										</DropdownMenu.Content>
									</div>
								</Dropdown>
							</div>
						{:else if message.done || siblings.length > 1}
							<div
								bind:this={buttonsContainerElement}
								class="flex items-center gap-0.5 overflow-x-auto buttons text-gray-600 dark:text-gray-300 px-0.5 h-[37px] {isLastMessage ||
								isSpeakingThisMessage
									? 'visible opacity-100'
									: 'invisible group-hover/message:visible opacity-0 group-hover/message:opacity-100'} transition-all duration-300 w-fit min-w-0 max-w-full toolbar-appear"
							>
								{#if siblings.length > 1}
									<div class="flex self-center min-w-fit" dir="ltr">
										<button
											aria-label={tr('上一条回复', 'Previous response')}
											class="self-center p-1 hover:bg-black/5 dark:hover:bg-white/5 dark:hover:text-white hover:text-black rounded-lg transition-all duration-200 hover:scale-110 active:scale-95"
											on:click={() => {
												showPreviousMessage(message);
											}}
										>
											<ChevronLeft class="size-3.5" strokeWidth={2.5} />
										</button>

										{#if messageIndexEdit}
											<div
												class="text-sm flex justify-center font-semibold self-center dark:text-gray-100 min-w-fit"
											>
												<input
													id="message-index-input-{message.id}"
													type="number"
													value={siblings.indexOf(message.id) + 1}
													min="1"
													max={siblings.length}
													on:focus={(e) => {
														e.target.select();
													}}
													on:blur={(e) => {
														gotoMessage(message, e.target.value - 1);
														messageIndexEdit = false;
													}}
													on:keydown={(e) => {
														if (e.key === 'Enter') {
															gotoMessage(message, e.target.value - 1);
															messageIndexEdit = false;
														}
													}}
													class="bg-transparent font-semibold self-center dark:text-gray-100 min-w-fit outline-hidden"
												/>/{siblings.length}
											</div>
										{:else}
											<!-- svelte-ignore a11y-no-static-element-interactions -->
											<div
												class="text-xs tracking-wider font-medium self-center text-gray-500 dark:text-gray-300 min-w-fit tabular-nums"
												on:dblclick={async () => {
													messageIndexEdit = true;

													await tick();
													const input = document.getElementById(
														`message-index-input-${message.id}`
													);
													if (input) {
														input.focus();
														input.select();
													}
												}}
											>
												{siblings.indexOf(message.id) + 1}/{siblings.length}
											</div>
										{/if}
										{#if siblingModelLabel}
											<div
												class="self-center ml-1 max-w-[9rem] truncate text-xs font-medium text-gray-500 dark:text-gray-500"
												title={siblingModelLabel}
												data-halo-sibling-model
											>
												{siblingModelLabel}
											</div>
										{/if}

										<button
											aria-label={tr('下一条回复', 'Next response')}
											class="self-center p-1 hover:bg-black/5 dark:hover:bg-white/5 dark:hover:text-white hover:text-black rounded-lg transition-all duration-200 hover:scale-110 active:scale-95"
											on:click={() => {
												showNextMessage(message);
											}}
										>
											<ChevronRight class="size-3.5" strokeWidth={2.5} />
										</button>
									</div>
									{#if message.done}
										<div
											class="w-px h-4 bg-gray-300/40 dark:bg-gray-600/40 mx-0.5 self-center"
										></div>
									{/if}
								{/if}

								{#if message.done}
									<!-- Copy and regenerate stay inline; the rest folds into "More", as on the phone. -->
									{#if versionCount > 1}
										<Tooltip content={`并排对比 ${versionCount} 个版本`} placement="bottom">
											<button
												type="button"
												aria-label="并排对比"
												class="{isLastMessage
													? 'visible'
													: 'invisible group-hover:visible'} p-1.5 hover:bg-black/5 dark:hover:bg-white/5 rounded-xl dark:hover:text-white hover:text-black transition-all duration-200 hover:scale-110 active:scale-95"
												data-halo-branch-compare
												on:click={() => (showCompare = true)}
											>
												<Columns2 class="w-4 h-4" strokeWidth={2} />
											</button>
										</Tooltip>
									{/if}
									<Tooltip content={$i18n.t('Copy')} placement="bottom">
										<button
											aria-label={$i18n.t('Copy')}
											class="{isLastMessage
												? 'visible'
												: 'invisible group-hover:visible'} p-1.5 hover:bg-black/5 dark:hover:bg-white/5 rounded-xl dark:hover:text-white hover:text-black transition-all duration-200 hover:scale-110 active:scale-95 copy-response-button"
											on:click={() => {
												copyToClipboard(message.content);
											}}
										>
											<Copy class="w-4 h-4" strokeWidth={2} />
										</button>
									</Tooltip>

									{#if canSpeakMessage}
										<SpeakButton
											id="speak-button-{message.id}"
											speechId={message.id}
											content={message.content}
											model={message.model}
											iconOnly={true}
											iconClassName="w-4 h-4"
											className="{isLastMessage || isSpeakingThisMessage
												? 'visible'
												: 'invisible group-hover:visible'} p-1.5 hover:bg-black/5 dark:hover:bg-white/5 rounded-xl dark:hover:text-white hover:text-black transition-all duration-200 hover:scale-110 active:scale-95 inline-flex items-center justify-center {isSpeakingThisMessage
												? 'text-primary-600 dark:text-primary-400'
												: ''}"
											onEnded={handleSpeechEnded}
										/>
									{/if}

									{#if canMakeCard}
										<HtmlCardButton
											{chatId}
											{message}
											buttonClass="{isLastMessage
												? 'visible'
												: 'invisible group-hover:visible'} p-1.5 hover:bg-black/5 dark:hover:bg-white/5 rounded-xl dark:hover:text-white hover:text-black transition-all duration-200 hover:scale-110 active:scale-95"
										/>
									{/if}

									{#if bookmarked}
										<Tooltip content="取消收藏" placement="bottom">
											<button
												type="button"
												aria-label="取消收藏"
												class="p-1.5 text-amber-600 hover:bg-black/5 dark:text-amber-400 dark:hover:bg-white/5 rounded-xl transition-all duration-200 hover:scale-110 active:scale-95"
												data-halo-bookmarked
												on:click={toggleBookmark}
											>
												<BookmarkIcon class="w-4 h-4" strokeWidth={2} fill="currentColor" />
											</button>
										</Tooltip>
									{/if}

									{#if !readOnly}
										{#if $settings?.regenerateMenu ?? true}
											<Dropdown
												bind:show={showRegenerateMenu}
												side="top"
												align="start"
												on:change={(e) => {
													if (!e.detail) regenerateInput = '';
												}}
											>
												<Tooltip content={$i18n.t('Regenerate')} placement="bottom">
													<button
														type="button"
														class="{isLastMessage
															? 'visible'
															: 'invisible group-hover:visible'} p-1.5 hover:bg-black/5 dark:hover:bg-white/5 rounded-xl dark:hover:text-white hover:text-black transition-all duration-200 hover:scale-110 active:scale-95 regenerate-response-button"
														aria-label={$i18n.t('Regenerate')}
													>
														<RefreshCw class="w-4 h-4" strokeWidth={2} />
													</button>
												</Tooltip>

												<div slot="content">
													<DropdownMenu.Content
														class="w-60 max-h-[min(34rem,80dvh)] overflow-y-auto scrollbar-hidden rounded-2xl px-1.5 py-1.5 border border-gray-300/30 dark:border-gray-700/50 z-50 bg-white dark:bg-gray-850 dark:text-white shadow-lg"
														sideOffset={8}
														side="top"
														align="start"
														transition={flyAndScale}
													>
														<!-- 自定义指令输入框 -->
														<div class="px-1.5 py-1.5">
															<form
																class="flex items-center gap-2 px-3 py-2 bg-gray-50 dark:bg-gray-800 rounded-xl"
																on:submit|preventDefault={() => {
																	if (regenerateInput.trim()) {
																		showRegenerateMenu = false;
																		regenerateResponse(message, {
																			instruction: regenerateInput.trim()
																		});
																		regenerateInput = '';
																	}
																}}
															>
																<input
																	type="text"
																	bind:value={regenerateInput}
																	placeholder={$i18n.t('Request changes to reply...')}
																	class="w-full bg-transparent text-sm outline-none placeholder:text-gray-400 dark:placeholder:text-gray-500"
																/>
																<button
																	type="submit"
																	class="p-1 rounded-lg text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 transition-colors {regenerateInput.trim()
																		? 'opacity-100'
																		: 'opacity-30 pointer-events-none'}"
																	disabled={!regenerateInput.trim()}
																>
																	<ArrowRight class="w-4 h-4" />
																</button>
															</form>
														</div>

														<hr class="border-black/5 dark:border-white/5 my-0.5" />

														<!-- 重试 -->
														<DropdownMenu.Item
															class="flex items-center gap-3 px-3 py-2.5 text-sm rounded-xl cursor-pointer hover:bg-gray-50 dark:hover:bg-gray-800"
															on:click={() => {
																showRegenerateMenu = false;
																doRegenerate();
															}}
														>
															<RefreshCw class="w-4 h-4 shrink-0" strokeWidth={1.75} />
															<span>{$i18n.t('Retry')}</span>
														</DropdownMenu.Item>

														<!-- 添加详细信息 -->
														<DropdownMenu.Item
															class="flex items-center gap-3 px-3 py-2.5 text-sm rounded-xl cursor-pointer hover:bg-gray-50 dark:hover:bg-gray-800"
															on:click={() => {
																showRegenerateMenu = false;
																regenerateResponse(message, {
																	instruction: $i18n.t('Please provide a more detailed response')
																});
															}}
														>
															<ListPlus class="w-4 h-4 shrink-0" strokeWidth={1.75} />
															<span>{$i18n.t('Add more detail')}</span>
														</DropdownMenu.Item>

														<!-- 更加简洁 -->
														<DropdownMenu.Item
															class="flex items-center gap-3 px-3 py-2.5 text-sm rounded-xl cursor-pointer hover:bg-gray-50 dark:hover:bg-gray-800"
															on:click={() => {
																showRegenerateMenu = false;
																regenerateResponse(message, {
																	instruction: $i18n.t('Please respond more concisely')
																});
															}}
														>
															<AlignLeft class="w-4 h-4 shrink-0" strokeWidth={1.75} />
															<span>{$i18n.t('More concise')}</span>
														</DropdownMenu.Item>

														<!-- 思考时间更长（条件显示） -->
														{#if modelSupportsThinking}
															<DropdownMenu.Item
																class="flex items-center gap-3 px-3 py-2.5 text-sm rounded-xl cursor-pointer hover:bg-gray-50 dark:hover:bg-gray-800"
																on:click={() => {
																	showRegenerateMenu = false;
																	regenerateResponse(message, { reasoningEffort: 'high' });
																}}
															>
																<Lightbulb class="w-4 h-4 shrink-0" strokeWidth={1.75} />
																<span>{$i18n.t('Think longer')}</span>
															</DropdownMenu.Item>
														{/if}

														<!-- 搜索网页（条件显示） -->
														{#if $config?.features?.enable_web_search}
															<DropdownMenu.Item
																class="flex items-center gap-3 px-3 py-2.5 text-sm rounded-xl cursor-pointer hover:bg-gray-50 dark:hover:bg-gray-800"
																on:click={() => {
																	showRegenerateMenu = false;
																	regenerateResponse(message, { webSearch: true });
																}}
															>
																<Globe class="w-4 h-4 shrink-0" strokeWidth={1.75} />
																<span>{$i18n.t('Search the web')}</span>
															</DropdownMenu.Item>
														{/if}

														{#if regenerateModelOptions.length > 0}
															<hr class="border-black/5 dark:border-white/5 my-0.5" />
															<div
																class="px-3 pt-1.5 pb-0.5 text-2xs font-medium text-gray-500 dark:text-gray-500"
															>
																{tr('换个模型重答', 'Answer with another model')}
															</div>
															{#each regenerateModelOptions as candidate (getModelSelectionId(candidate))}
																<DropdownMenu.Item
																	class="flex items-center gap-3 px-3 py-2 text-sm rounded-xl cursor-pointer hover:bg-gray-50 dark:hover:bg-gray-800"
																	data-halo-regenerate-model={getModelSelectionId(candidate)}
																	on:click={() => regenerateWithModel(candidate)}
																>
																	<ModelIcon
																		src={candidate?.info?.meta?.profile_image_url ??
																			candidate?.meta?.profile_image_url ??
																			`${WEBUI_BASE_URL}/static/favicon.png`}
																		alt=""
																		bare={true}
																		className="size-4 shrink-0 rounded"
																	/>
																	<span class="truncate">{regenerateModelName(candidate)}</span>
																</DropdownMenu.Item>
															{/each}
														{/if}
													</DropdownMenu.Content>
												</div>
											</Dropdown>
										{:else}
											<Tooltip content={$i18n.t('Regenerate')} placement="bottom">
												<button
													aria-label={$i18n.t('Regenerate')}
													type="button"
													class="{isLastMessage
														? 'visible'
														: 'invisible group-hover:visible'} p-1.5 hover:bg-black/5 dark:hover:bg-white/5 rounded-xl dark:hover:text-white hover:text-black transition-all duration-200 hover:scale-110 active:scale-95 regenerate-response-button"
													on:click={() => {
														doRegenerate();
													}}
												>
													<RefreshCw class="w-4 h-4" strokeWidth={2} />
												</button>
											</Tooltip>
										{/if}
									{/if}

									<Dropdown bind:show={showMoreMenu} side="top" align="start">
										<Tooltip content={$i18n.t('More')} placement="bottom">
											<button
												type="button"
												class="{isLastMessage
													? 'visible'
													: 'invisible group-hover:visible'} p-1.5 hover:bg-black/5 dark:hover:bg-white/5 rounded-xl dark:hover:text-white hover:text-black transition-all duration-200 hover:scale-110 active:scale-95"
												aria-label={$i18n.t('More')}
												aria-haspopup="menu"
												aria-expanded={showMoreMenu}
											>
												<EllipsisHorizontal className="w-4 h-4" strokeWidth="2" />
											</button>
										</Tooltip>

										<div slot="content">
											<DropdownMenu.Content
												class="w-52 max-h-[min(34rem,80dvh)] overflow-y-auto scrollbar-hidden rounded-2xl px-1.5 py-1.5 border border-gray-300/30 dark:border-gray-700/50 z-50 bg-white dark:bg-gray-850 dark:text-white shadow-lg"
												sideOffset={8}
												side="top"
												align="start"
												transition={flyAndScale}
											>
												{#if !readOnly && ($user?.role === 'user' ? ($user?.permissions?.chat?.edit ?? true) : true)}
													<DropdownMenu.Item
														class={menuItemClass}
														on:click={() => {
															showMoreMenu = false;
															editMessageHandler();
														}}
													>
														<PencilLine class="w-4 h-4 shrink-0" strokeWidth={1.75} />
														<span>{$i18n.t('Edit')}</span>
													</DropdownMenu.Item>
												{/if}

												{#if !readOnly && branchSupported}
													<DropdownMenu.Item
														class="{menuItemClass} {isBranching ? 'opacity-50' : ''}"
														disabled={isBranching}
														on:click={() => {
															showMoreMenu = false;
															onBranchMessage(message.id);
														}}
													>
														<GitBranchPlus class="w-4 h-4 shrink-0" strokeWidth={1.75} />
														<span>{branchTooltip}</span>
													</DropdownMenu.Item>
												{/if}

												{#if canCompare}
													<DropdownMenu.Item
														class={menuItemClass}
														data-halo-compare-menu
														on:click={() => {
															showMoreMenu = false;
															showCompare = true;
														}}
													>
														<Columns2 class="w-4 h-4 shrink-0" strokeWidth={1.75} />
														<span>并排对比</span>
													</DropdownMenu.Item>
												{/if}

												{#if critiquable}
													<DropdownMenu.Item
														class="{menuItemClass} {critiqueStarting ? 'opacity-50' : ''}"
														disabled={critiqueStarting}
														data-halo-critique
														on:click={startCritique}
													>
														<SearchCheck class="w-4 h-4 shrink-0" strokeWidth={1.75} />
														<span>挑毛病</span>
													</DropdownMenu.Item>
												{/if}

												{#if picturable}
													<DropdownMenu.Item
														class="{menuItemClass} {pictureStarting ? 'opacity-50' : ''}"
														disabled={pictureStarting}
														data-halo-make-picture
														on:click={makePicture}
													>
														<ImagePlus class="w-4 h-4 shrink-0" strokeWidth={1.75} />
														<span>生成配图</span>
													</DropdownMenu.Item>
												{/if}

												{#if bookmarkable}
													<DropdownMenu.Item
														class="{menuItemClass} {bookmarkBusy ? 'opacity-50' : ''}"
														disabled={bookmarkBusy}
														data-halo-bookmark-toggle
														on:click={() => {
															showMoreMenu = false;
															toggleBookmark();
														}}
													>
														<BookmarkIcon
															class="w-4 h-4 shrink-0"
															strokeWidth={1.75}
															fill={bookmarked ? 'currentColor' : 'none'}
														/>
														<span>{bookmarked ? '取消收藏' : '收藏'}</span>
													</DropdownMenu.Item>
												{/if}

												{#if journalable}
													<DropdownMenu.Item class={menuItemClass} data-halo-journal-menu on:click={openJournalEntry}>
														<NotebookPen class="w-4 h-4 shrink-0" strokeWidth={1.75} />
														<span>记到日志</span>
													</DropdownMenu.Item>
												{/if}

												{#if message.usage}
													<DropdownMenu.Item
														class={menuItemClass}
														on:click={() => {
															showMoreMenu = false;
															void toggleStats();
														}}
													>
														<Info class="w-4 h-4 shrink-0" strokeWidth={1.75} />
														<span>{showStats ? tr('隐藏统计信息', 'Hide stats') : tr('统计信息', 'Stats')}</span>
													</DropdownMenu.Item>
												{/if}

												{#if !readOnly}
													{#if isLastMessage}
														<DropdownMenu.Item
															class={menuItemClass}
															on:click={() => {
																showMoreMenu = false;
																continueResponse();
															}}
														>
															<PlayCircle class="w-4 h-4 shrink-0" strokeWidth={1.75} />
															<span>{$i18n.t('Continue Response')}</span>
														</DropdownMenu.Item>

														{#each model?.actions ?? [] as action}
															<DropdownMenu.Item
																class={menuItemClass}
																on:click={() => {
																	showMoreMenu = false;
																	actionMessage(action.id, message);
																}}
															>
																{#if action.icon_url}
																	<img
																		src={action.icon_url}
																		class="w-4 h-4 shrink-0 {action.icon_url.includes('svg')
																			? 'dark:invert-[80%]'
																			: ''}"
																		alt=""
																	/>
																{:else}
																	<Sparkles strokeWidth="2.1" className="size-4 shrink-0" />
																{/if}
																<span>{action.name}</span>
															</DropdownMenu.Item>
														{/each}
													{/if}

													{#if message?.parentId}
														<hr class="border-black/5 dark:border-white/5 my-0.5" />
														<DropdownMenu.Item
															class={menuItemClass}
															data-halo-reply-handoff="video"
															on:click={handOffReplyToVideo}
														>
															<SidebarModeIcon mode="video" className="w-4 h-4 shrink-0 text-fuchsia-600 dark:text-fuchsia-400" />
															<span>{tr('做成视频', 'Make a video')}</span>
														</DropdownMenu.Item>
													{/if}

													<hr class="border-black/5 dark:border-white/5 my-0.5" />

													<DropdownMenu.Item
														class="{menuItemClass} text-red-600 dark:text-red-400"
														on:click={() => {
															showMoreMenu = false;
															deleteMessageHandler();
														}}
													>
														<Trash2 class="w-4 h-4 shrink-0" strokeWidth={1.75} />
														<span>{$i18n.t('Delete')}</span>
													</DropdownMenu.Item>
												{/if}
											</DropdownMenu.Content>
										</div>
									</Dropdown>
								{/if}
							</div>
						{/if}
					</div>

					{#if showStats && message.usage}
						<div
							id="message-stats-{message.id}"
							class="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 px-0.5 text-2xs text-gray-500 dark:text-gray-400 tabular-nums"
						>
							<!-- An agent's tokens/s mixes model time with tool time: meaningless. -->
							{#if stats?.speed && !isAgentReply}
								<span>{tr('速度', 'Speed')} {stats.speed} T/s</span>
							{/if}
							{#if stats?.tokens}
								<span>{tr('消耗', 'Tokens')} {stats.tokens} {$i18n.t('Token')}</span>
							{/if}
							{#if stats?.elapsed}
								<span>{tr('耗时', 'Elapsed')} {stats.elapsed} s</span>
							{/if}
							{#each usageDetailRows(message.usage) as [label, value]}
								<span>{label} {value}</span>
							{/each}
						</div>
					{/if}

					<!-- [REACTION_FEATURE] Commented out - reaction display disabled for now
					{#if reactions.length > 0}
						<div class="flex flex-wrap gap-1.5 mt-1.5">
							{#each reactions as reaction}
								<button
									class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs border transition-colors {reaction.user_ids.includes($user?.id)
										? 'bg-blue-50 dark:bg-blue-900/20 border-blue-300 dark:border-blue-700'
										: 'bg-gray-50 dark:bg-gray-800 border-gray-200 dark:border-gray-700 hover:bg-gray-100 dark:hover:bg-gray-750'}"
									on:click={() => toggleReaction(reaction.name)}
								>
									{#if $shortCodesToEmojis[reaction.name]}
										<img
											src="/assets/emojis/{$shortCodesToEmojis[reaction.name].toLowerCase()}.svg"
											alt={reaction.name}
											class="w-3.5 h-3.5"
										/>
									{:else}
										:{reaction.name}:
									{/if}
									<span class="text-gray-500 dark:text-gray-400 tabular-nums">{reaction.count}</span>
								</button>
							{/each}
						</div>
					{/if}
					-->

					{#if (isLastMessage || ($settings?.keepFollowUpPrompts ?? false)) && message.done && !readOnly && (message?.followUps ?? []).length > 0}
						<div class="mt-2 flex flex-wrap gap-2">
							{#each message.followUps as followUp}
								<button
									type="button"
									class="text-xs px-2.5 py-1.5 rounded-full border border-gray-200 dark:border-gray-700 hover:bg-black/5 dark:hover:bg-white/5 transition"
									on:click={() => {
										if ($settings?.insertFollowUpPrompt ?? false) {
											setInputText(followUp);
										} else {
											submitMessage(message?.id, followUp);
										}
									}}
								>
									{followUp}
								</button>
							{/each}
						</div>
					{/if}
								</div>
							</div>
						{/if}
					</div>
				</div>
			</div>
		</div>
	</div>
	{/key}

<style>
	.message-outline-host {
		--message-outline-gutter: 0px;
	}

	.message-outline-host-active {
		--message-outline-gutter: 24px;
	}

	.message-outline-body {
		display: flex;
		flex-direction: column;
		min-width: 0;
		padding-inline-start: var(--message-outline-gutter);
		transition: padding-inline-start 140ms ease;
	}

	.buttons::-webkit-scrollbar {
		display: none; /* for Chrome, Safari and Opera */
	}

	.buttons {
		-ms-overflow-style: none; /* IE and Edge */
		scrollbar-width: none; /* Firefox */
	}

	.buttons button {
		position: relative;
	}

	.buttons button::after {
		content: '';
		position: absolute;
		inset: 0;
		border-radius: inherit;
		opacity: 0;
		transition: opacity 0.2s ease;
		background: radial-gradient(circle at center, currentColor 0%, transparent 70%);
		pointer-events: none;
	}

	.buttons button:hover::after {
		opacity: 0.04;
	}

	.toolbar-appear {
		animation: toolbar-fade-in 0.3s ease-out both;
	}

	@keyframes toolbar-fade-in {
		from {
			opacity: 0;
			transform: translateY(4px);
		}
		to {
			opacity: 1;
			transform: translateY(0);
		}
	}
</style>
