<script lang="ts">
	import { launch } from '$lib/components/orbit/launch';
	import { playOn } from '$lib/components/orbit/on';
	import { artUrl } from '$lib/components/orbit/art';
	import type { i18n as I18n } from 'i18next';
	import SubmitShortcutHint from '$lib/components/common/SubmitShortcutHint.svelte';
	import type { Readable } from 'svelte/store';
	import { afterUpdate, getContext, onDestroy, onMount, tick } from 'svelte';
	import '$lib/components/starcore/starcore.css';
	import '$lib/components/teams/teams.css';
	import '$lib/components/teams/deck/deck.css';
	import './studio-deck.css';
	import DeckPanel from '$lib/components/teams/deck/DeckPanel.svelte';
	import { toast } from 'svelte-sonner';
	import { get } from 'svelte/store';

	import {
		getImageGenerationModels,
		getImageUsageConfig
	} from '$lib/apis/images';
	import type {
		ImageGenerationModel,
		ImageGenerationRequest,
		ImageUsageConfig
	} from '$lib/apis/images';
	import { uploadFileReliably } from '$lib/utils/reliable-upload';
	import { WEBUI_API_BASE_URL } from '$lib/constants';
	import { getImageDefaultModelBrief } from '$lib/apis/image-default-model';
	import HaloSelect from '$lib/components/common/HaloSelect.svelte';
	import ImagePreview from '$lib/components/common/ImagePreview.svelte';
	import Modal from '$lib/components/common/Modal.svelte';
	import StudioFlowSetting from '$lib/components/settings/StudioFlowSetting.svelte';
	import ArrowDownTray from '$lib/components/icons/ArrowDownTray.svelte';
	import ArrowsPointingOut from '$lib/components/icons/ArrowsPointingOut.svelte';
	import ChatBubble from '$lib/components/icons/ChatBubble.svelte';
	import Clipboard from '$lib/components/icons/Clipboard.svelte';
	import LightBulb from '$lib/components/icons/LightBulb.svelte';
	import DocumentArrowDown from '$lib/components/icons/DocumentArrowDown.svelte';
	import DocumentArrowUpSolid from '$lib/components/icons/DocumentArrowUpSolid.svelte';
	import MagnifyingGlass from '$lib/components/icons/MagnifyingGlass.svelte';
	import Pencil from '$lib/components/icons/Pencil.svelte';
	import XMark from '$lib/components/icons/XMark.svelte';
	import Tooltip from '$lib/components/common/Tooltip.svelte';
	import UploadProgress from '$lib/components/common/UploadProgress.svelte';
	import PhotoSolid from '$lib/components/icons/PhotoSolid.svelte';
	import Sparkles from '$lib/components/icons/Sparkles.svelte';
	import GarbageBin from '$lib/components/icons/GarbageBin.svelte';
	import PromptPicker from '$lib/components/chat/MessageInput/PromptPicker.svelte';
	import { WEBUI_NAME, imageStudioTemplates, settings, user } from '$lib/stores';
	import { orderPrompts } from '$lib/utils/prompt-order';
	import { copyToClipboard } from '$lib/utils';
	import { localizeCommonError } from '$lib/utils/common-errors';
	import { getModelChatDisplayName, getModelDisplayParts } from '$lib/utils/model-display';
	import {
		getBuiltinImageEngine,
		getNativeAspectRatioOptions,
		isKnownNativeAspectRatio,
		isOffiagyImageModel,
		nativeAspectRatioLabel,
		OFFIAGY_IMAGE_MODEL_ID,
		pickDefaultImageModel
	} from '$lib/utils/image-generation';
	import {
		GALLERY_ORIGIN_FILTERS,
		closestRatio,
		galleryCaption,
		galleryOrigin,
		type GalleryOrigin
	} from '$lib/utils/image-gallery';
	import {
		IMAGE_FRAME_CUSTOM,
		IMAGE_FRAME_PRESETS,
		WORKSPACE_IMAGE_SIZE_PRESETS,
		extractImageConstraintFromError,
		formatPixelCount,
		getImageFramePreset,
		getRecommendedImageSizes,
		imageFrameFromSettings,
		imageFrameRequest,
		isImageFrameChoice,
		parseImageSize,
		type ImageFrameChoice,
		type ImageFrameId,
		type LearnedImageConstraint
	} from '$lib/utils/workspace-image-generation';
	import {
		applyImageTemplateEdit,
		collectImageTemplateTags,
		composeTemplatePrompt,
		describeImageTemplateSettings,
		filterImageTemplates,
		isJsonPromptTemplate,
		mergeImageTemplates,
		normalizeImportedImageTemplates,
		replaceImageTemplate,
		serializeImageTemplates,
		sortImageTemplates,
		type ImageTemplate,
		type ImageTemplateSort
	} from '$lib/utils/image-templates';
	import {
		clearImageStudioItems,
		deleteImageStudioItem,
		getImageStudioItemPage,
		setGalleryFavorite,
		getImageStudioItems,
		importLegacyImageStudioItems,
		getKeptCompares,
		keepComparePick,
		type KeptCompare,
		upsertImageStudioItems,
		type ImageStudioLegacyImportResult,
		setGalleryAlbum,
		ALBUM_NAMES,
		type AlbumId
	} from '$lib/apis/image-studio';
	import {
		IMAGE_STUDIO_HISTORY_LIMIT,
		IMAGE_STUDIO_MIGRATION_MARKER_KEY,
		normalizeImageStudioData,
		fallbackToOriginal,
		imageThumbUrl,
		parseImageStudioMigrationMarker,
		parseStoredImageStudioList,
		partitionImageStudioItems,
		planImageStudioLocalMigration,
		serializeImageStudioMigrationMarker,
		toImageStudioItemForms,
		type GalleryImage,
		type GenerationHistory,
		type ImageStudioData,
		type ImageStudioItemForm,
		type ImageStudioMigrationMarker
	} from '$lib/utils/image-studio-storage';
	import {
		INSPIRATION_RATIO_TOLERANCE,
		inspirationFrame,
		inspirationSize,
		inspirationTags,
		inspirationTemplate,
		type InspirationItem
	} from '$lib/utils/image-inspiration';
	import { readArchives, type ImageArchive } from '$lib/utils/image-archive-outbox';
	import { downloadImageFile, imageDownloadErrorKey } from '$lib/utils/image-download';
	import {
		clearPendingImageRun,
		isImageRunInFlight,
		newImageRunId,
		readPendingImageRun
	} from '$lib/utils/image-studio-run';
	import {
		COMPARE_MAX_MODELS,
		COMPARE_MIN_MODELS,
		buildCompareRequest,
		buildImageRequest,
		clearPendingCompareRun,
		compareFrameFromSettings,
		imageModelTraits,
		initialCompareModels,
		readPendingCompareRuns,
		requestRatio,
		toggleCompareModel,
		type CompareCell
	} from '$lib/utils/image-compare';
	import ImageCompareResults from './ImageCompareResults.svelte';
	import RecentCompares from './RecentCompares.svelte';
	import { blindEnded, blindOrder, endBlind, type BlindEnd } from '$lib/components/orbit/blind';
	import ImageGridSplitModal from './ImageGridSplitModal.svelte';
	import ImageAnnotateModal from './ImageAnnotateModal.svelte';
	import AssetCardModal from './AssetCardModal.svelte';
	import AssetCardPickerModal from './AssetCardPickerModal.svelte';
	import InspirationLibrary from './InspirationLibrary.svelte';
	import ConfirmDialog from '$lib/components/common/ConfirmDialog.svelte';
	import {
		ASSET_CARD_CATEGORIES,
		categoryLabel,
		attachedCardImages,
		collectAssetImageUrls,
		composeImagePromptWithAssets,
		fileIdFromUrl,
		normalizeAssetCardRows,
		type AssetCardCategory,
		type AssetCardImage,
		type StudioAssetCard
	} from '$lib/utils/studio-assets';
	import {
		createImageRuns,
		type GeneratedImage,
		type RunRecord,
		type RunSession,
		type StudioRun
	} from './image-runs';
	import {
		CHAT_IMAGE_HANDOFF_KEY,
		imageFileIdFromUrl,
		ownedStudioImage,
		readStudioRequest,
		serializeChatImageHandoff
	} from '$lib/utils/image-handoff';
	import { handOff, HANDOFF_KEY, HANDOFF_PATH, takeHandoff, type HandoffOrigin } from '$lib/utils/handoff';
	import { getFileById } from '$lib/apis/files';
	import SidebarModeIcon from '$lib/components/layout/Sidebar/SidebarModeIcon.svelte';
	import {
		getStudioFlow,
		startStudioPrep,
		type StudioFlow,
		type StudioPrepForm,
		type StudioPrepJob,
		type StudioPrepResult
	} from '$lib/apis/studio-prep';
	import { flowName, imageFlowSummary, prepErrorText, waitForPrep } from '$lib/utils/studio-prep';
	import HandoffBack from '$lib/components/common/HandoffBack.svelte';
	import { createStudioCancel } from '$lib/utils/studio-cancel';
	import StudioCancelNotice from '$lib/components/common/StudioCancelNotice.svelte';
	import StudioPrepPanel from '$lib/components/common/StudioPrepPanel.svelte';
	import { promptPalette } from '$lib/utils/prompt-palette';
	import LoadMore from '$lib/components/common/LoadMore.svelte';
	import { warp } from '$lib/components/scifi/scifi';
	import { clearModeDraft, setModeDraft } from '$lib/components/scifi/mode-relay';
	import { afterNavigate, goto, replaceState } from '$app/navigation';
	import { translateWithDefault } from '$lib/i18n';
	import RunConsole from '$lib/components/starcore/RunConsole.svelte';
	import RenderBay from '$lib/components/starcore/RenderBay.svelte';
	import StatusChip from '$lib/components/teams/StatusChip.svelte';
	import { shortId, type RunStep, type RunTone, type TelemetryItem } from '$lib/components/starcore/run-model';
	import { classifyImageGenerationError, imageGenerationErrorHint } from '$lib/utils/image-generation-errors';

	type ViewState = 'loading' | 'ready' | 'disabled' | 'denied' | 'error';

	const TAB_KEYS = ['workbench', 'prompts', 'inspiration', 'assets', 'gallery', 'history'] as const;
	type TabKey = (typeof TAB_KEYS)[number];
	const isTabKey = (value: unknown): value is TabKey => TAB_KEYS.includes(value as TabKey);

	type ImageGenerationTemplate = ImageTemplate;

	type WorkspaceImagePrefs = {
		selectionKey?: string;
		model?: string;
		credential_source?: string;
		connection_index?: number | null;
		model_ref?: Record<string, unknown> | null;
		// 画幅 the user last picked by hand (auto when never). The pixel presets of older builds
		// (presetSize / useCustomSize) are not read: the studio starts on 自动.
		frame?: string;
		// the last custom WxH typed, offered again when 自定义 is picked
		customSize?: string;
		aspect_ratio?: string;
		numberOfImages?: string;
		// Older builds also kept resolution, steps, negativePrompt, background and quality: the page
		// no longer asks for them (the model and the route decide), so they are not read back.
		learnedConstraints?: Record<string, LearnedImageConstraint>;
		// the models last picked for 对比 (the switch itself starts off every visit)
		compareModels?: string[];
	};

	const WORKSPACE_IMAGE_PREFS_KEY = 'workspace:image-studio:prefs:v1';
	// Templates, gallery and history are stored per user on the server. The next
	// three keys are legacy localStorage slots from older builds: read once to move
	// that data into the account, never written again, never deleted.
	const WORKSPACE_IMAGE_TEMPLATES_KEY = 'workspace:image-studio:templates:v1';
	const WORKSPACE_IMAGE_GALLERY_KEY = 'workspace:image-studio:gallery:v1';
	const WORKSPACE_IMAGE_HISTORY_KEY = 'workspace:image-studio:history:v1';
	const WORKSPACE_IMAGE_ACTIVE_TAB_KEY = 'workspace:image-studio:active-tab:v1';
	const i18n = getContext<Readable<I18n>>('i18n');

	let loaded = false;
	let loading = false;
	let preferencesReady = false;
	let lastPersistedPrefsSnapshot = '';
	let viewState: ViewState = 'loading';
	let loadError: string | null = null;
	let imageModels: ImageGenerationModel[] = [];
	let imageModelSearchQuery = '';
	let imageModelSearchResults: ImageGenerationModel[] = [];
	let selectedModelSearchResult: ImageGenerationModel | null = null;
	let imageModelSearchTimer: ReturnType<typeof setTimeout> | null = null;
	let imageModelSearchRequestId = 0;
	let prompt = '';
	let selectedModel = '';
	let rememberedModelPrefs: {
		selectionKey: string;
		model: string;
		credential_source: string;
		connection_index: number | null;
		model_ref: Record<string, unknown> | null;
	} = { selectionKey: '', model: '', credential_source: '', connection_index: null, model_ref: null };
	let selectedModelRawId = '';
	// 画幅 (utils/workspace-image-generation.ts), for the models without their own ratio list:
	// `frame` is the one in use; `preferredFrame` the one picked by hand, the only one remembered.
	// A template's frame or a past run's applies to this visit only, and a template's goes back
	// to the user's own when the template is let go.
	let frame: ImageFrameChoice = 'auto';
	let preferredFrame: ImageFrameChoice = 'auto';
	let frameFromTemplate = false;
	let customSizeInput = '';
	let preferredCustomSize = '';
	// a native-ratio model's 画幅 (Gemini, Grok); 自动 sends none
	let selectedAspectRatioOption = 'auto';
	let selectedResolution = '1k';
	let steps = 0;
	let canSubmit = false;
	let blockedReason: string | null = null;

	// 提示词增强 (utils/studio-prep.ts): the writer picked in 设置 → 界面 → 生图提示词增强 (gpt-chat
	// by default) rewrites the prompt, looking real things up on the web first when the picture
	// needs them to be right (no 精答 / 讨论 for one picture). The text goes into the box to read
	// before 生成. Approval 'manual': only 增强 enhances; 'user' (我来确认): 生成 first enhances, the
	// user changes the text (by hand or by asking: 按意见改) and 确认生成 is the go-ahead.
	let prepJob: StudioPrepJob | null = null;
	let prepared: { result: StudioPrepResult; original: string; model: string } | null = null;
	let prepDestroyed = false;
	let promptFlow: StudioFlow | null = null;
	let flowLoadFailed = false;
	// a failed read again (the dialog closing) keeps the flow already in effect
	const loadPromptFlow = async () => {
		flowLoadFailed = false;
		try {
			const { flow } = await getStudioFlow(localStorage.token, 'image', false);
			if (!flow || !['manual', 'user'].includes(flow.approval)) throw new Error('Unknown image approval mode');
			if (!prepDestroyed) promptFlow = flow;
		} catch {
			if (!prepDestroyed && !promptFlow) flowLoadFailed = true;
		}
	};
	// 增强 settings changed on the workbench itself (the same card as 设置 → 界面 → 对话): used as
	// soon as one is saved, read again when the dialog closes; not while an enhancement runs
	let showFlowSetting = false;
	let flowSettingOpened = false;
	const openFlowSetting = () => {
		if (preparing) return;
		showFlowSetting = true;
		flowSettingOpened = true;
	};
	const useSavedFlow = (flow: StudioFlow) => {
		if (!prepDestroyed && ['manual', 'user'].includes(flow?.approval)) {
			promptFlow = flow;
			flowLoadFailed = false;
		}
	};
	$: if (flowSettingOpened && !showFlowSetting) {
		flowSettingOpened = false;
		void loadPromptFlow();
	}
	let promptFeedback = '';
	let prepEpoch = 0;
	let prepStarting = false;
	const PROMPT_FEEDBACK_MAX = 2000;
	const cancelReceipt = createStudioCancel('image', () => !prepDestroyed && pageOwner === $user?.id ? pageOwner : '',
		() => localStorage.token, message => { prepJob = null; toast.info(message); });
	$: preparing = !!$cancelReceipt || prepStarting || prepJob?.status === 'running';
	$: if (prepared && !prompt.trim()) prepared = null;
	// the 色卡 of the enhanced prompt, read from the box so it follows the user's edits
	$: palette = prepared ? promptPalette(prompt) : [];
	$: confirmFirst = promptFlow?.approval === 'user';
	// a prompt put back by 再画 / 复用 is the one really sent then: drawn again as it is, unless changed
	let restoredPrompt = '';
	// …or one picked from the 灵感库: it made a picture as it stands, so it is sent as it is too
	let restoredFrom: 'run' | 'inspiration' = 'run';
	$: promptRestored = confirmFirst && !prepared && !!restoredPrompt && prompt.trim() === restoredPrompt;
	// 生成 would enhance first: nothing enhanced (or put back) is in the box yet
	$: promptPending = confirmFirst && !prepared && !promptRestored;
	$: prepWriter = flowName(promptFlow?.writer) || prepared?.result.by || 'gpt-chat';
	let workspaceNoModels = false;
	let learnedConstraints: Record<string, LearnedImageConstraint> = {};

	// What only the user knows is asked on the page: what to draw, the frame, how many, a GIF, a
	// transparent background. Quality, steps, a negative prompt, other backgrounds and a resolution
	// are left to the model and its route (auto = the field is not sent); a template or a past run
	// that carries them still applies them, said under 参数 with a way back (resetExtras).
	let numberOfImages = '1';
	let negativePrompt = '';
	// auto | transparent from the page; a template may bring opaque / white / black
	let background = 'auto';
	// gpt-image quality tier; auto omits the field so the upstream default applies
	let quality = 'auto';
	// Starts as a still every visit, the background on auto: asked for, not remembered.
	let outputFormat: 'still' | 'gif' = 'still';

	// 标签页状态
	let activeTab: TabKey = 'workbench';
	// 灵感库 is mounted on its first visit and then only hidden, so it keeps its place in the list
	let inspirationOpened = false;
	$: if (activeTab === 'inspiration') inspirationOpened = true;

	// 模板相关
	let templateName = '';
	let templateTags = '';
	let savedTemplates: ImageGenerationTemplate[] = [];
	let templateSearchQuery = '';
	let templateTagFilter = '';
	let templateSortBy: ImageTemplateSort = 'recent';
	let templateFileInput: HTMLInputElement | null = null;
	// The saved template the workbench currently holds (set by "Load"), so the
	// save section can overwrite it with the current settings instead of always
	// creating a new one.
	let loadedTemplateId: string | null = null;
	let showSaveTemplate = false;
	$: loadedTemplate = loadedTemplateId
		? (savedTemplates.find((template) => template.id === loadedTemplateId) ?? null)
		: null;
	// Editor (prompts tab) for a template's name, tags and prompt text.
	let showTemplateEditor = false;
	let editingTemplate: ImageGenerationTemplate | null = null;
	let editName = '';
	let editTags = '';
	let editPrompt = '';
	let editNegativePrompt = '';
	let templateEditSaving = false;
	$: editingTemplateSettings = editingTemplate
		? describeImageTemplateSettings(editingTemplate.config)
		: [];
	// Once loaded, the list is mirrored into the store the chat composer reads
	// its image-mode quick commands from, so edits show up there without a reload.
	let studioDataLoaded = false;
	$: if (studioDataLoaded) {
		imageStudioTemplates.set(savedTemplates);
	}
	// selected: the studio's hue lit (starcore.css .sc-lit), the same language as every mode page
	const activeTagChipClass = 'sc-lit';
	const idleTagChipClass =
		'border-gray-200 bg-white text-gray-600 hover:bg-gray-100 dark:border-gray-700 dark:bg-gray-900/60 dark:text-gray-300 dark:hover:bg-gray-800';

	// 图库相关 — a page at a time, newest first; the search and 收藏 are read from the server, so
	// they cover every picture, not only the pages scrolled to.
	// 24 tiles fill a screen and a half on a desktop; the next page is read before the end shows.
	const GALLERY_PAGE = 24;
	const HISTORY_PAGE = 30;
	let galleryImages: GalleryImage[] = [];
	let showDarkroomMatch = false;
	let gallerySearchQuery = '';
	let gallerySortBy = 'recent';
	let galleryNext: string | null = null;
	let galleryLoadingMore = false;
	let favoritesSaving = new Set<string>();
	const galleryDeleting = new Set<string>();
	let galleryWriteRevision = 0;
	// 来源: the studio, a chat, Hermes or a team ('' = 全部); filtered by the server like the search
	let galleryOriginFilter: '' | GalleryOrigin = '';
	// 画册: the theme picked on the shelf over the gallery (orbit/AlbumShelf.svelte); the server filters
	let galleryAlbum: '' | AlbumId = '';
	let galleryAsked: { q: string; favorites: boolean; origin: '' | GalleryOrigin; album?: AlbumId } = {
		q: '',
		favorites: false,
		origin: ''
	};
	let gallerySearchTimer: ReturnType<typeof setTimeout> | null = null;

	// 历史记录相关 (a page at a time too)
	let generationHistory: GenerationHistory[] = [];
	let historyNext: string | null = null;
	let historyWriteRevision = 0;
	const historyDeleting = new Set<string>();
	let historyLoadingMore = false;

	let generatedImages: GeneratedImage[] = [];
	// 渲染舱 (the right-hand results): the last run as it really went — what was asked (model,
	// size, how many), whether it used the enhanced prompt, rendering → drawn or failed (one
	// request returns every picture at once), then saved to the gallery (its own request).
	type RunView = {
		id: string;
		model: string;
		size: string;
		ratio: number;
		count: number;
		enhanced: boolean;
		references: boolean;
		startedAt: number;
		endedAt: number | null;
		render: 'active' | 'done' | 'failed';
		save: 'pending' | 'active' | 'done' | 'handled' | 'failed';
		error: string;
		hint: string;
	};
	let runView: RunView | null = null;
	let unconfirmed: StudioRun | null = null;
	let lastRun: StudioRun | null = null;
	// pictures that arrived while this page waited for them: they develop once
	let freshResults = false;
	let lastPrompt = '';
	let generationStartedAt = 0;
	// While a run is out: the seconds waited, and how long the last finished run of
	// this model took (gpt-image takes 20 s to a few minutes, the button alone said nothing).
	let elapsedSeconds = 0;
	let elapsedTimer: ReturnType<typeof setInterval> | null = null;
	const stopElapsedTimer = () => {
		if (elapsedTimer) clearInterval(elapsedTimer);
		elapsedTimer = null;
	};
	$: lastRunSeconds = (() => {
		const last = generationHistory.find(
			(item) =>
				item.status === 'success' &&
				item.createdAt &&
				item.completedAt &&
				(!selectedModel || item.parameters?.modelId === selectedModel)
		);
		return last ? Math.round(((last.completedAt ?? 0) - (last.createdAt ?? 0)) / 1000) : 0;
	})();

	// Reference images: with any, the request goes to the model's edit route (gpt-image edits
	// from them). Uploaded like chat attachments; gallery images can be added as they are.
	const MAX_REFERENCE_IMAGES = 4;
	// progress: 0–100 while the file goes out (100 = sent, the server is storing it).
	type ReferenceImage = { url: string; fromAsset?: boolean; preview?: string; uploading?: boolean; progress?: number };
	let referenceImages: ReferenceImage[] = [];
	// Grid split & doodle annotate modals (#111)
	let gridSplitOpen = false;
	let gridSplitUrl = '';
	let gridSplitTitle = '';
	let gridSplitPrompt = '';
	let annotateOpen = false;
	let annotateUrl = '';
	let annotateTitle = '';
	let annotateReplaceIndex: number | null = null;
	// Reusable character / style / scene asset cards (#112)
	let assetCards: StudioAssetCard[] = [];
	let assetCardsLoaded = false;
	let selectedAssetCardIds: string[] = [];
	let assetCardModalOpen = false;
	let editingAssetCard: StudioAssetCard | null = null;
	let assetCardInitImage: AssetCardImage | null = null;
	let assetCardInitDesc = '';
	let assetPickerOpen = false;
	let assetSearchQuery = '';
	let assetCategoryFilter: '' | AssetCardCategory = '';
	let assetDeleteTarget: StudioAssetCard | null = null;
	let assetDeleteConfirmOpen = false;

	$: selectedAssetCards = assetCards.filter((card) => selectedAssetCardIds.includes(card.id));
	$: visibleAssetCards = assetCards.filter((card) => {
		if (assetCategoryFilter && card.category !== assetCategoryFilter) return false;
		const q = assetSearchQuery.trim().toLowerCase();
		if (!q) return true;
		return (
			card.name.toLowerCase().includes(q) ||
			card.description.toLowerCase().includes(q) ||
			(card.voiceNote || '').toLowerCase().includes(q)
		);
	});

	const openGridSplit = (url: string, title = '', sourcePrompt = '') => {
		if (!url) return;
		gridSplitUrl = url;
		gridSplitTitle = title;
		gridSplitPrompt = sourcePrompt;
		gridSplitOpen = true;
	};

	const openAnnotate = (url: string, title = '', replaceIndex: number | null = null) => {
		if (!url) return;
		annotateUrl = url;
		annotateTitle = title;
		annotateReplaceIndex = replaceIndex;
		annotateOpen = true;
	};

	const handleGridSavedGallery = async (
		event: CustomEvent<{ urls: { url: string; width: number; height: number; index: number }[] }>
	) => {
		const list = event.detail?.urls ?? [];
		if (!list.length) return;
		const now = Date.now();
		const created: GalleryImage[] = list.map((item, i) => ({
			id: `gallery_split_${now}_${i}_${Math.random().toString(36).slice(2, 6)}`,
			url: item.url,
			title: gridSplitTitle ? `${gridSplitTitle} · 宫格 ${item.index}` : `宫格切分 ${item.index}`,
			prompt: gridSplitPrompt || '宫格切分',
			model: '宫格切分',
			size: `${item.width}x${item.height}`,
			createdAt: now + i,
			tags: ['宫格切分']
		}));
		try {
			await upsertImageStudioItems(localStorage.token, toImageStudioItemForms('gallery', created));
			galleryWriteRevision++;
			galleryImages = [...created.reverse(), ...galleryImages];
			toast.success(`已切分并存入图库（${created.length} 张）`);
		} catch (error) {
			console.warn('Failed to save split cells to gallery', error);
			toast.error('切分图已上传，但写入图库记录失败');
		}
	};

	const handleGridUseReferences = (event: CustomEvent<{ urls: string[] }>) => {
		const urls = event.detail?.urls ?? [];
		if (!urls.length) return;
		for (const url of urls) addReferenceUrl(url);
		activeTab = 'workbench';
		toast.success(`已带入 ${urls.length} 张切分图作为参考图`);
	};

	const handleAnnotateUseReference = (
		event: CustomEvent<{ url: string; replaceIndex: number | null }>
	) => {
		const { url, replaceIndex } = event.detail;
		if (!url) return;
		if (replaceIndex !== null && replaceIndex >= 0 && replaceIndex < referenceImages.length) {
			const prev = referenceImages[replaceIndex];
			if (prev?.preview) URL.revokeObjectURL(prev.preview);
			referenceImages = referenceImages.map((item, i) => (i === replaceIndex ? { url } : item));
		} else {
			addReferenceUrl(url);
		}
		activeTab = 'workbench';
		toast.success('已将标注图设为参考图，可直接描述修改要求');
	};

	const handleAnnotateSaveGallery = async (
		event: CustomEvent<{ url: string; width: number; height: number }>
	) => {
		const { url, width, height } = event.detail;
		if (!url) return;
		const now = Date.now();
		const entry: GalleryImage = {
			id: `gallery_annotate_${now}_${Math.random().toString(36).slice(2, 6)}`,
			url,
			title: annotateTitle ? `${annotateTitle}（标注）` : '涂鸦标注图',
			prompt: annotateTitle || '涂鸦标注',
			model: '涂鸦标注',
			size: `${width}x${height}`,
			createdAt: now,
			tags: ['涂鸦标注']
		};
		try {
			await upsertImageStudioItems(localStorage.token, toImageStudioItemForms('gallery', [entry]));
			galleryWriteRevision++;
			galleryImages = [entry, ...galleryImages];
			toast.success('标注图已存入图库');
		} catch (error) {
			console.warn('Failed to save annotated image to gallery', error);
			toast.error('标注图已上传，但写入图库失败');
		}
	};

	const openNewAssetCard = (initialImage: AssetCardImage | null = null, initialDesc = '') => {
		editingAssetCard = null;
		assetCardInitImage = initialImage;
		assetCardInitDesc = initialDesc;
		assetCardModalOpen = true;
	};

	const openEditAssetCard = (card: StudioAssetCard) => {
		editingAssetCard = card;
		assetCardInitImage = null;
		assetCardInitDesc = '';
		assetCardModalOpen = true;
	};

	const onAssetCardSaved = (event: CustomEvent<StudioAssetCard>) => {
		const card = event.detail;
		const exists = assetCards.some((c) => c.id === card.id);
		assetCards = exists
			? assetCards.map((c) => (c.id === card.id ? card : c)).sort((a, b) => b.updatedAt - a.updatedAt)
			: [card, ...assetCards];
		if (selectedAssetCardIds.includes(card.id)) syncAssetReferences(selectedAssetCardIds);
	};

	const requestDeleteAssetCard = (card: StudioAssetCard) => {
		assetDeleteTarget = card;
		assetDeleteConfirmOpen = true;
	};

	const deleteAssetCard = async (card: StudioAssetCard) => {
		try {
			await deleteImageStudioItem(localStorage.token, card.id);
			assetCards = assetCards.filter((c) => c.id !== card.id);
			detachAssetCard(card.id);
			toast.success(`已删除资产卡「${card.name}」`);
		} catch (error) {
			console.warn('Failed to delete asset card', error);
			toast.error('删除资产卡失败');
		} finally {
			assetDeleteTarget = null;
		}
	};

	// Keep uploads, explicit references and images still used by another selected card.
	const syncAssetReferences = (ids: string[], addMissing = true) => {
		selectedAssetCardIds = ids;
		const chosen = assetCards.filter((c) => ids.includes(c.id));
		const wanted = new Set(chosen.flatMap((card) => attachedCardImages(card).map((img) => img.url)));
		const kept = referenceImages.filter((ref) => !ref.fromAsset || wanted.has(ref.url));
		const newUrls = addMissing
			? collectAssetImageUrls(chosen, kept.map((ref) => ref.url), MAX_REFERENCE_IMAGES)
					.slice(0, Math.max(0, MAX_REFERENCE_IMAGES - kept.length))
			: [];
		referenceImages = [...kept, ...newUrls.map((url) => ({ url, fromAsset: true }))];
		return { chosen, newUrls };
	};

	const applySelectedAssetCards = (ids: string[]) => {
		const { chosen, newUrls } = syncAssetReferences(ids);
		if (chosen.length) {
			toast.success(
				`已带入 ${chosen.length} 张资产卡${newUrls.length ? `，附带 ${newUrls.length} 张参考图` : ''}`
			);
		}
	};

	const detachAssetCard = (id: string) => {
		syncAssetReferences(selectedAssetCardIds.filter((item) => item !== id), false);
	};
	let referenceInput: HTMLInputElement;
	$: referenceUploading = referenceImages.some((ref) => ref.uploading);
	// Why the generate button waits: all uploading references together, in whole percent.
	$: referenceUploadPercent = (() => {
		const pending = referenceImages.filter((ref) => ref.uploading);
		if (pending.length === 0) return null;
		const sum = pending.reduce((total, ref) => total + (ref.progress ?? 0), 0);
		return Math.floor(sum / pending.length);
	})();
	$: referenceUrls = referenceImages.filter((ref) => !ref.uploading && ref.url).map((ref) => ref.url);

	const addReferenceFiles = async (fileList: Iterable<File> | null | undefined) => {
		const images = Array.from(fileList ?? []).filter((file) => file.type.startsWith('image/'));
		const room = MAX_REFERENCE_IMAGES - referenceImages.length;
		if (images.length > room) {
			toast.info($i18n.t('Up to {{count}} reference images', { count: MAX_REFERENCE_IMAGES }));
		}
		await Promise.all(
			images.slice(0, Math.max(0, room)).map(async (file) => {
				const ref: ReferenceImage = {
					url: '',
					preview: URL.createObjectURL(file),
					uploading: true,
					progress: 0
				};
				referenceImages = [...referenceImages, ref];
				try {
					// Survives the page going to the background; an image uploaded before is not sent again.
					const { file: uploaded } = await uploadFileReliably(localStorage.token, file, {
						process: false,
						onProgress: ({ percent }) => {
							if (!ref.uploading || ref.progress === percent) return;
							ref.progress = percent;
							referenceImages = referenceImages;
						}
					});
					if (!uploaded?.id) throw new Error('upload failed');
					ref.url = `${WEBUI_API_BASE_URL}/files/${uploaded.id}/content`;
					ref.uploading = false;
					delete ref.progress;
					referenceImages = referenceImages;
				} catch (error) {
					console.warn('Failed to upload reference image', error);
					referenceImages = referenceImages.filter((item) => item !== ref);
					toast.error($i18n.t('Failed to upload image'));
				}
			})
		);
	};

	const addReferenceUrl = (url: string) => {
		if (!url) return;
		const existing = referenceImages.find((ref) => ref.url === url);
		if (existing) {
			if (existing.fromAsset) {
				delete existing.fromAsset;
				referenceImages = referenceImages;
			}
			return;
		}
		if (referenceImages.length >= MAX_REFERENCE_IMAGES) {
			toast.info($i18n.t('Up to {{count}} reference images', { count: MAX_REFERENCE_IMAGES }));
			return;
		}
		referenceImages = [...referenceImages, { url }];
	};

	const removeReference = (index: number) => {
		const [removed] = referenceImages.splice(index, 1);
		if (removed?.preview) URL.revokeObjectURL(removed.preview);
		referenceImages = referenceImages;
	};

	const handlePromptPaste = (event: ClipboardEvent) => {
		const files = Array.from(event.clipboardData?.files ?? []).filter((file) =>
			file.type.startsWith('image/')
		);
		if (files.length === 0) return;
		event.preventDefault();
		void addReferenceFiles(files);
	};

	const handleReferenceDrop = (event: DragEvent) => {
		const files = Array.from(event.dataTransfer?.files ?? []);
		if (!files.some((file) => file.type.startsWith('image/'))) return;
		event.preventDefault();
		void addReferenceFiles(files);
	};
	let resultsSectionElement: HTMLElement | null = null;

	let linkedImage = '';
	function revealLinkedImage(id:string, rows:GalleryImage[]) {
		const found = rows.find(image => image.id === id);
		if (!found) return;
		openGalleryPreview(found);
		linkedImage = '';
	}
	$: if (linkedImage && activeTab === 'gallery') revealLinkedImage(linkedImage, galleryImages);
	let previewOpen = false;
	let previewSrc = '';
	let previewAlt = '';
	// the gallery picture in the preview: 上一张 / 下一张 step through the gallery as listed
	let previewGalleryId = '';
	// a 对比 picture in the preview: 上一张 / 下一张 step through the models, its name on top
	let previewCompareId = '';
	const openGalleryPreview = (image: GalleryImage) => {
		previewCompareId = '';
		previewGalleryId = image.id;
		previewSrc = image.url;
		previewAlt = galleryCaption(image);
		previewOpen = true;
	};
	$: if (!previewOpen) {
		previewGalleryId = '';
		previewCompareId = '';
	}
	$: previewGalleryIndex = previewGalleryId
		? sortedGalleryImages.findIndex((image) => image.id === previewGalleryId)
		: -1;
	$: previewGalleryImage = previewGalleryIndex >= 0 ? sortedGalleryImages[previewGalleryIndex] : null;
	const stepGalleryPreview = (step: number) => {
		const image = sortedGalleryImages[previewGalleryIndex + step];
		if (image) openGalleryPreview(image);
	};
	$: previewPrev =
		previewGalleryIndex > 0
			? () => stepGalleryPreview(-1)
			: previewCompareIndex > 0
				? () => showCompareShot(compareShots[previewCompareIndex - 1].id)
				: null;
	$: previewNext =
		previewGalleryIndex >= 0 && previewGalleryIndex < sortedGalleryImages.length - 1
			? () => stepGalleryPreview(1)
			: previewCompareIndex >= 0 && previewCompareIndex < compareShots.length - 1
				? () => showCompareShot(compareShots[previewCompareIndex + 1].id)
				: null;
	let selectedModelNeedsReselection = false;
	let imageModelReselectionPrompted = false;
	const WORKSPACE_IMAGE_MODEL_SELECTOR_ID = 'workspace-image-model-selector';
	const MODEL_CONNECTION_AMBIGUOUS_CODE = 'model_connection_ambiguous';
	const MODEL_CONNECTION_STALE_CODE = 'model_connection_stale';

	const isAdmin = () => $user?.role === 'admin';
	const formatError = (error: unknown) =>
		localizeCommonError(error, (key, options) => $i18n.t(key, options));
	const getModelResolutionDetail = (error: unknown) => {
		if (!error || typeof error !== 'object') return null;

		const detail =
			'detail' in error && error.detail && typeof error.detail === 'object' ? error.detail : error;
		if (!detail || typeof detail !== 'object') return null;
		const payload = detail as Record<string, unknown>;

		const code = typeof payload.code === 'string' ? payload.code : '';
		if (code !== MODEL_CONNECTION_AMBIGUOUS_CODE && code !== MODEL_CONNECTION_STALE_CODE) {
			return null;
		}

		return {
			code,
			message: typeof payload.message === 'string' ? payload.message : '',
			requestedModelId:
				typeof payload.requested_model_id === 'string' ? payload.requested_model_id : ''
		};
	};
	const openImageModelSelector = async (searchValue = '') => {
		const button = document.getElementById(WORKSPACE_IMAGE_MODEL_SELECTOR_ID) as HTMLButtonElement | null;
		if (!button) return;
		button.click();
		await tick();
		const input = document.querySelector(
			'[data-bits-select-content] input, [role="listbox"] input'
		) as HTMLInputElement | null;
		if (!input) return;
		input.focus();
		if (searchValue) {
			input.value = searchValue;
			input.dispatchEvent(new Event('input'));
		}
	};
	const getModelOptionValue = (model: ImageGenerationModel | null | undefined) =>
		`${model?.selection_id ?? model?.selection_key ?? model?.legacy_id ?? model?.id ?? ''}`.trim();
	const mergeImageModelLists = (...modelLists: ImageGenerationModel[][]) => {
		const seen = new Set<string>();
		const merged: ImageGenerationModel[] = [];
		for (const list of modelLists) {
			for (const model of list ?? []) {
				const key = getModelOptionValue(model);
				if (!key || seen.has(key)) continue;
				seen.add(key);
				merged.push(model);
			}
		}
		return merged;
	};
	const getModelLegacyValues = (model: ImageGenerationModel | null | undefined) =>
		[model?.legacy_id, ...(model?.legacy_ids ?? [])]
			.map((value) => `${value ?? ''}`.trim())
			.filter(Boolean);
	const findUniqueImageModelByIdentity = (models: ImageGenerationModel[], value: string) => {
		const id = `${value ?? ''}`.trim();
		if (!id) return { model: null as ImageGenerationModel | null, ambiguous: false };

		const exact =
			models.find((model) => model.selection_id === id) ??
			models.find((model) => model.selection_key === id) ??
			null;
		if (exact) return { model: exact, ambiguous: false };

		const compatibleMatches = models.filter(
			(model) => getModelLegacyValues(model).includes(id) || model.id === id
		);

		return {
			model: compatibleMatches.length === 1 ? compatibleMatches[0] : null,
			ambiguous: compatibleMatches.length > 1
		};
	};
	const requireImageModelReselection = (message: string) => {
		const previousModelId = selectedModelRawId || selectedModel;
		selectedModel = '';
		selectedModelRawId = '';
		selectedModelNeedsReselection = true;
		if (!imageModelReselectionPrompted) {
			toast.error($i18n.t(message));
			imageModelReselectionPrompted = true;
		}
		void openImageModelSelector(previousModelId);
	};
	const getModelSourceBadge = (model: ImageGenerationModel | null | undefined) => {
		const source = `${model?.source ?? ''}`.trim().toLowerCase();
		if (source === 'shared') {
			return $i18n.t('Shared');
		}
		if (source === 'personal') {
			return $i18n.t('Personal');
		}
		return '';
	};
	const getModelLabel = (model: ImageGenerationModel | null | undefined) =>
		getModelChatDisplayName(model as { id?: string; name?: string; connection_name?: string } | null) ||
		`${model?.name ?? model?.id ?? ''}`.trim();

	// 「自动」「竖版 2:3」, or the custom WxH
	const imageFrameLabel = (choice: ImageFrameChoice, customSize: string, i18nInstance: any) => {
		if (choice === IMAGE_FRAME_CUSTOM) {
			return `${customSize ?? ''}`.trim() || translateWithDefault(i18nInstance, '自定义', 'Custom');
		}
		const preset = getImageFramePreset(choice);
		if (!preset) return '';
		const name = translateWithDefault(i18nInstance, preset.labelZh, preset.labelEn);
		return preset.ratio ? `${name} ${preset.ratio}` : name;
	};

	const loadWorkspacePrefs = () => {
		try {
			const raw = localStorage.getItem(WORKSPACE_IMAGE_PREFS_KEY);
			if (!raw) return;

			const prefs = JSON.parse(raw) as WorkspaceImagePrefs;
			selectedModel = `${prefs?.selectionKey ?? prefs?.model ?? ''}`.trim();
			selectedModelRawId = `${prefs?.model ?? ''}`.trim();
			rememberedModelPrefs = {
				selectionKey: selectedModel,
				model: selectedModelRawId,
				credential_source: `${prefs?.credential_source ?? ''}`,
				connection_index: prefs?.connection_index ?? null,
				model_ref: prefs?.model_ref ?? null
			};
			preferredCustomSize = parseImageSize(prefs?.customSize)?.value ?? '';
			const savedFrame = `${prefs?.frame ?? ''}`.trim();
			preferredFrame =
				isImageFrameChoice(savedFrame) &&
				(savedFrame !== IMAGE_FRAME_CUSTOM || Boolean(preferredCustomSize))
					? savedFrame
					: 'auto';
			frame = preferredFrame;
			customSizeInput = preferredCustomSize;
			selectedAspectRatioOption = `${prefs?.aspect_ratio ?? 'auto'}`.trim() || 'auto';
			numberOfImages = `${prefs?.numberOfImages ?? '1'}`.trim() || '1';
			rememberedCompareModels = Array.isArray(prefs?.compareModels)
				? prefs.compareModels
						.filter((value): value is string => typeof value === 'string' && Boolean(value))
						.slice(0, COMPARE_MAX_MODELS)
				: [];

			learnedConstraints =
				prefs?.learnedConstraints && typeof prefs.learnedConstraints === 'object'
					? prefs.learnedConstraints
					: {};
			lastPersistedPrefsSnapshot = raw;
		} catch (error) {
			console.warn('Failed to load workspace image prefs', error);
		}
	};

	$: selectableImageModels = mergeImageModelLists(
		imageModels,
		imageModelSearchQuery.trim() ? imageModelSearchResults : [],
		selectedModelSearchResult ? [selectedModelSearchResult] : []
	);
	// Base name as the label and the connection as the small badge, the same
	// split the chat model picker uses (was "gpt-image | cch").
	$: modelOptions = selectableImageModels.map((model) => {
		const parts = getModelDisplayParts(
			model as { id?: string; name?: string; connection_name?: string } | null
		);
		return {
			value: getModelOptionValue(model),
			label: parts.base || getModelLabel(model),
			description: isOffiagyImageModel(model)
				? translateWithDefault(
						$i18n,
						'Google 账号（offiagy）出图，只对本次有效',
						'Google account (offiagy), this visit only'
					)
				: model.detection_method === 'search'
					? $i18n.t('Search result. Use it only if this model supports image generation.')
					: model.id,
			badge: [parts.connection, getModelSourceBadge(model)].filter(Boolean).join(' · ')
		};
	});
	// the ratios this model really draws (Gemini drops the rest without a word)
	$: nativeAspectRatioOptions = getNativeAspectRatioOptions(selectedModelMeta);

	$: selectedModelLabel =
		modelOptions.find((option) => option.value === selectedModel)?.label ?? selectedModel;
	$: selectedModelMeta =
		selectableImageModels.find((model) => getModelOptionValue(model) === selectedModel) ?? null;
	$: if (selectedModel && selectedModelMeta) {
		selectedModelNeedsReselection = false;
	}
	$: usesNativeAspectRatioControls = Boolean(
		selectedModelMeta &&
			(selectedModelMeta?.size_mode === 'aspect_ratio' || selectedModelMeta?.supports_resolution)
	);
	$: showsResolutionControl = Boolean(selectedModelMeta?.supports_resolution);
	// a ratio the model does not draw (another model's, a remembered or a template's): 自动
	$: if (
		usesNativeAspectRatioControls &&
		!nativeAspectRatioOptions.some((option) => option.value === selectedAspectRatioOption)
	) {
		selectedAspectRatioOption = 'auto';
	}
	$: nativeRatioLabel = nativeAspectRatioLabel(selectedAspectRatioOption, (zh, en) =>
		translateWithDefault($i18n, zh, en)
	);
	// gpt-image and the other OpenAI-route models take neither steps nor a negative prompt, and
	// only tell transparent from opaque backgrounds (routers/images.py drops the rest).
	$: usesOpenAIImageRoute = getBuiltinImageEngine(selectedModelMeta) === 'openai';
	$: usesOffiagyImage = isOffiagyImageModel(selectedModelMeta);
	// routes that take only a prompt (the shape said in words): no steps, no negative prompt
	$: usesPromptShapeRoute = usesOpenAIImageRoute || usesOffiagyImage;
	$: showsStepsControl = !showsResolutionControl && !usesPromptShapeRoute;
	$: if (usesOpenAIImageRoute && ['white', 'black', 'custom'].includes(background)) {
		background = 'opaque';
	}
	$: showsQualityControl = Boolean(selectedModelMeta?.supports_quality);
	// a GIF and a transparent background are asked for on the page; a GIF's background is the model's
	$: offersGif = showsQualityControl;
	$: offersTransparent = !usesOffiagyImage && !(offersGif && outputFormat === 'gif');
	// Settings the page does not ask for, in effect because a template or a past run brought them.
	const BACKGROUND_LABELS: Record<string, [string, string]> = {
		opaque: ['不透明背景', 'Opaque background'],
		white: ['白色背景', 'White background'],
		black: ['黑色背景', 'Black background']
	};
	const QUALITY_LABELS: Record<string, [string, string]> = {
		low: ['低', 'low'],
		medium: ['中', 'medium'],
		high: ['高', 'high']
	};
	$: extras = [
		showsQualityControl && QUALITY_LABELS[quality]
			? trText(`质量 ${QUALITY_LABELS[quality][0]}`, `Quality ${QUALITY_LABELS[quality][1]}`)
			: '',
		showsStepsControl && steps > 0 ? trText(`步数 ${steps}`, `${steps} steps`) : '',
		!usesPromptShapeRoute && negativePrompt.trim() ? trText('负面提示词', 'Negative prompt') : '',
		!usesOffiagyImage && BACKGROUND_LABELS[background]
			? trText(...BACKGROUND_LABELS[background])
			: '',
		showsResolutionControl && selectedResolution !== '1k' ? selectedResolution.toUpperCase() : ''
	].filter(Boolean);
	const resetExtras = () => {
		quality = 'auto';
		steps = 0;
		negativePrompt = '';
		if (BACKGROUND_LABELS[background]) background = 'auto';
		selectedResolution = '1k';
	};
	$: usingCustomSize = frame === IMAGE_FRAME_CUSTOM;
	// what the frame asks for: a standard size (方形 / 竖版 / 横版, or the custom WxH), an aspect
	// ratio alone (故事版 / 宽屏), or nothing (自动: the description decides)
	$: frameRequest = imageFrameRequest(frame, customSizeInput);
	$: activeSize = frameRequest.size ?? '';
	$: activeSizeParsed = parseImageSize(activeSize);
	$: frameRatio = usingCustomSize
		? (activeSizeParsed?.aspectRatio ?? null)
		: (getImageFramePreset(frame)?.ratio ?? null);
	$: frameLabel = imageFrameLabel(frame, customSizeInput, $i18n);
	$: currentConstraint = selectedModel ? learnedConstraints[selectedModel] ?? null : null;
	$: recommendedSizes = getRecommendedImageSizes(activeSize, {
		minPixels: currentConstraint?.minPixels,
		limit: 3
	});
	$: if (selectedModelMeta?.id) {
		selectedModelRawId = selectedModelMeta.id;
	}

	// only a custom size is checked: the frames ask for standard sizes or none at all
	$: sizeValidation = (() => {
		if (usesNativeAspectRatioControls || !usingCustomSize) {
			return null;
		}

		if (usingCustomSize && !activeSize) {
			return {
				kind: 'empty',
				blocking: true,
				title: $i18n.t('Custom size is required'),
				description: $i18n.t('Enter a custom size like {{example}}.', { example: '1344x768' })
			};
		}

		if (usingCustomSize && !activeSizeParsed) {
			return {
				kind: 'format',
				blocking: true,
				title: $i18n.t('Custom size format is invalid'),
				description: $i18n.t('Use a value like {{example}}.', { example: '1344x768' })
			};
		}

		if (currentConstraint?.minPixels && activeSizeParsed) {
			if (activeSizeParsed.pixels < currentConstraint.minPixels) {
				return {
					kind: 'minPixels',
					blocking: true,
					title: $i18n.t("Current size does not meet this model's requirement."),
					description: $i18n.t(
						'{{size}} has {{pixels}} pixels. This model currently requires at least {{minPixels}} pixels.',
						{
							size: activeSizeParsed.value,
							pixels: formatPixelCount(activeSizeParsed.pixels),
							minPixels: formatPixelCount(currentConstraint.minPixels)
						}
					)
				};
			}
		}

		return null;
	})();

	$: blockedReason =
		viewState !== 'ready'
			? viewState === 'denied'
				? $i18n.t('Image generation access required')
				: viewState === 'disabled'
					? $i18n.t('Image generation is disabled by the administrator.')
					: loadError || $i18n.t('Failed to load image generation settings.')
			: unconfirmed
				? trText('上一张图的结果尚未确认。', 'The previous image result is not confirmed.')
			: compareUnknown
				? trText('对比里还有结果尚未确认。', 'A comparison result is not confirmed yet.')
			: !promptFlow
				? (flowLoadFailed
					? trText('未读到提示词确认设置，暂不能生成。', 'Approval settings unavailable. Generation is paused.')
					: trText('正在读取提示词确认设置…', 'Loading prompt approval settings…'))
			: workspaceNoModels
				? $i18n.t('Image models are unavailable right now. Check your image settings.')
			: compareMode && compareChosen.length < COMPARE_MIN_MODELS
				? trText(
						`对比至少选 ${COMPARE_MIN_MODELS} 个模型，现在选了 ${compareChosen.length} 个。`,
						`Pick at least ${COMPARE_MIN_MODELS} models to compare.`
					)
				: selectedModelNeedsReselection || !selectedModel
					? $i18n.t('Model not selected')
				: compareMode
					? null
					: sizeValidation?.description ?? null;

	// the composer's last line: what happens when 生成 is pressed (or is happening)
	$: nextLine = loading || compareBusy
		? trText(
				'正在出图：可以离开这页，回来接着看；出好自动进图库。',
				'Drawing: you can leave this page and come back; the pictures go to the gallery.'
			)
		: promptRestored && restoredFrom === 'inspiration'
			? trText(
					`${compareMode ? `${compareNames} 同时` : `${selectedModelLabel || '模型'} `}按灵感库的提示词直接出图，不再增强；改了字会先增强。`,
					`${compareMode ? compareNames : selectedModelLabel || 'The model'} draws the prompt from the library as it is; changed words are enhanced first.`
				)
		: promptRestored
			? trText(
					`${compareMode ? `${compareNames} 同时` : `${selectedModelLabel || '模型'} `}按放回来的提示词出图，这是当时发出的定稿，不再增强；改了字会先增强。`,
					`${compareMode ? compareNames : selectedModelLabel || 'The model'} draws the prompt put back as it was sent; changed words are enhanced first.`
				)
		: compareMode
			? promptPending
				? trText(
						`先用 ${prepWriter} 增强提示词给你确认，确认后 ${compareNames} 同时出图，各 1 张；出好各自进图库。`,
						`${prepWriter} enhances the prompt for you to confirm first, then ${compareNames} draw it at once, one each.`
					)
				: trText(
						`${compareNames} 同时出图，各 1 张${referenceImages.length ? '，按参考图改' : ''}；${$playOn ? '到齐了一起亮出来，先不说哪张是谁画的' : '先出好的先显示'}，各自进图库。`,
						`${compareNames} draw it at once, one each; ${$playOn ? 'they show together, without names until you pick one,' : 'each shows as it arrives'} and go to the gallery.`
					)
		: promptPending
			? trText(
					`先用 ${prepWriter} 增强提示词给你确认，确认后 ${selectedModelLabel || '模型'} 出图${referenceImages.length ? '（按参考图改）' : ''}；出好自动进图库。`,
					`${prepWriter} enhances the prompt for you to confirm first, then ${selectedModelLabel || 'the model'} draws it; the pictures go to the gallery.`
				)
		: trText(
				`${selectedModelLabel || '模型'} 直接出图${lastRunSeconds ? `，上次约 ${lastRunSeconds} 秒` : ''}${referenceImages.length ? '，按参考图改' : ''}；出好自动进图库。`,
				`${selectedModelLabel || 'The model'} draws it${lastRunSeconds ? ` (about ${lastRunSeconds}s last time)` : ''}${referenceImages.length ? ' from the reference images' : ''}; the pictures go to the gallery.`
			);

	$: canSubmit =
		!loading &&
		!compareBusy &&
		!compareUnknown &&
		(!compareMode || compareChosen.length >= COMPARE_MIN_MODELS) &&
		!preparing &&
		!!promptFlow &&
		!unconfirmed &&
		viewState === 'ready' &&
		imageModels.length > 0 &&
		Boolean(selectedModel) &&
		!selectedModelNeedsReselection &&
		Boolean(prompt.trim()) &&
		!referenceUploading &&
		(compareMode || !sizeValidation?.blocking);

	// offiagy is picked for this visit only: the studio keeps remembering the model before it
	$: if (selectedModel && selectedModelMeta && !usesOffiagyImage) {
		rememberedModelPrefs = {
			selectionKey: selectedModel,
			model: selectedModelMeta?.id ?? selectedModelRawId ?? '',
			credential_source: selectedModelMeta?.source ?? '',
			connection_index: selectedModelMeta?.connection_index ?? null,
			model_ref: selectedModelMeta?.model_ref ?? null
		};
	}
	$: currentPrefsSnapshot = preferencesReady
		? JSON.stringify({
				...rememberedModelPrefs,
				frame: preferredFrame,
				customSize: preferredCustomSize,
				aspect_ratio: selectedAspectRatioOption,
				numberOfImages,
				learnedConstraints,
				...(rememberedCompareModels.length ? { compareModels: rememberedCompareModels } : {})
			})
		: '';

	$: if (
		preferencesReady &&
		currentPrefsSnapshot &&
		currentPrefsSnapshot !== lastPersistedPrefsSnapshot
	) {
		try {
			localStorage.setItem(WORKSPACE_IMAGE_PREFS_KEY, currentPrefsSnapshot);
			lastPersistedPrefsSnapshot = currentPrefsSnapshot;
		} catch (error) {
			console.warn('Failed to persist workspace image prefs', error);
		}
	}

	$: if (activeTab) {
		saveActiveTab(activeTab);
	}

	$: filteredGalleryImages = galleryImages.filter((img) => {
		if (gallerySortBy === 'favorites' && !img.favorite) return false;
		if (galleryOriginFilter && galleryOrigin(img) !== galleryOriginFilter) return false;
		if (!gallerySearchQuery.trim()) return true;
		const query = gallerySearchQuery.toLowerCase();
		return (
			img.prompt.toLowerCase().includes(query) ||
			(img.title ?? '').toLowerCase().includes(query) ||
			img.model.toLowerCase().includes(query) ||
			img.tags?.some((tag) => tag.toLowerCase().includes(query))
		);
	});

	$: sortedGalleryImages = (() => {
		const filtered = [...filteredGalleryImages];
		if (gallerySortBy === 'recent') {
			return filtered.sort((a, b) => b.createdAt - a.createdAt);
		} else if (gallerySortBy === 'favorites') {
			return filtered.sort((a, b) => (b.favorite ? 1 : 0) - (a.favorite ? 1 : 0));
		}
		return filtered;
	})();

	const readLegacyStudioData = (): ImageStudioData => {
		try {
			return normalizeImageStudioData({
				templates: parseStoredImageStudioList(localStorage.getItem(WORKSPACE_IMAGE_TEMPLATES_KEY)),
				gallery: parseStoredImageStudioList(localStorage.getItem(WORKSPACE_IMAGE_GALLERY_KEY)),
				history: parseStoredImageStudioList(localStorage.getItem(WORKSPACE_IMAGE_HISTORY_KEY))
			});
		} catch (error) {
			console.warn('Failed to read legacy image studio data', error);
			return normalizeImageStudioData({});
		}
	};

	const applyStudioData = (data: ImageStudioData) => {
		savedTemplates = data.templates;
		galleryImages = data.gallery;
		generationHistory = data.history;
		studioDataLoaded = true;
	};

	const persistStudioItems = async (items: ImageStudioItemForm[], token = localStorage.token) => {
		if (items.length === 0) return true;
		try {
			await upsertImageStudioItems(token, items);
			return true;
		} catch (error) {
			console.warn('Failed to sync image studio items', error);
			toast.error($i18n.t('Failed to sync to the server'));
			return false;
		}
	};

	// Uploads whatever an older build left in this browser's localStorage, once.
	// Two gates: the browser marker below (per browser on purpose: a second
	// account signing in on the same device must not inherit the first
	// account's prompts and images) and the server, which accepts one legacy
	// upload per account and refuses it once the account holds or has deleted
	// server data. So a browser without a marker cannot bring deleted items back.
	const migrateLegacyStudioData = async (server: ImageStudioData) => {
		let marker: ImageStudioMigrationMarker | null = null;
		try {
			marker = parseImageStudioMigrationMarker(
				localStorage.getItem(IMAGE_STUDIO_MIGRATION_MARKER_KEY)
			);
		} catch (error) {
			console.warn('Failed to read image studio migration marker', error);
		}
		if (marker) return;

		const plan = planImageStudioLocalMigration(readLegacyStudioData(), server);
		let uploaded = 0;
		if (plan.forms.length > 0) {
			let result: ImageStudioLegacyImportResult;
			try {
				result = await importLegacyImageStudioItems(localStorage.token, plan.forms);
			} catch (error) {
				// No marker is written, so the upload is retried on the next visit.
				console.warn('Failed to upload legacy image studio data', error);
				toast.error($i18n.t('Failed to sync to the server'));
				return;
			}
			if (result.accepted) {
				uploaded = result.uploaded;
				applyStudioData(plan.merged);
				toast.success(
					$i18n.t('Moved {{count}} saved items from this browser to your account', {
						count: uploaded
					})
				);
			} else {
				// The account is past its one legacy upload; this browser's copy
				// stays local and is never deleted.
				console.info(
					'Skipped uploading legacy image studio data: the account already migrated',
					result.migration
				);
			}
		}

		try {
			localStorage.setItem(
				IMAGE_STUDIO_MIGRATION_MARKER_KEY,
				serializeImageStudioMigrationMarker({
					userId: $user?.id ?? '',
					migratedAt: Date.now(),
					uploaded
				})
			);
		} catch (error) {
			console.warn('Failed to record image studio migration', error);
		}
	};

	const galleryOf = (rows: unknown[]) => partitionImageStudioItems(rows).gallery;
	const historyOf = (rows: unknown[]) => partitionImageStudioItems(rows).history;
	// A cursor belongs to one query. A page read that overlapped a confirmed write
	// needs a fresh snapshot (including membership in 收藏), not just patched tiles.
	const readGalleryPage = async (asked: typeof galleryAsked, before: string | null = null) => {
		const current = () => galleryAsked === asked && !prepDestroyed && sameSession(gallerySession);
		try {
			while (current()) {
				const revision = galleryWriteRevision;
				const page = await getImageStudioItemPage(gallerySession.token, 'gallery', {
					limit: GALLERY_PAGE, ...asked, before
				});
				if (!current()) return;
				if (revision !== galleryWriteRevision) continue;
				const rows = galleryOf(page.items).filter((image) => !galleryDeleting.has(image.id));
				if (before) {
					const seen = new Set(galleryImages.map((image) => image.id));
					galleryImages = [...galleryImages, ...rows.filter((image) => !seen.has(image.id))];
				} else {
					galleryImages = rows;
				}
				galleryNext = page.next;
				return;
			}
		} catch (error) {
			if (!current()) return;
			console.warn('Failed to load the gallery', error);
			toast.error($i18n.t('Failed to load'));
		}
	};

	const queueGallerySearch = (q: string, favorites: boolean, origin: '' | GalleryOrigin, album: '' | AlbumId) => {
		const sameAlbum = album === (galleryAsked.album ?? '');
		if (q === galleryAsked.q && favorites === galleryAsked.favorites && origin === galleryAsked.origin && sameAlbum)
			return;
		// typing waits for a pause; a pick (收藏, 来源, 画册) asks at once
		const delay = favorites !== galleryAsked.favorites || origin !== galleryAsked.origin || !sameAlbum ? 0 : 300;
		const asked = { q, favorites, origin, ...(album ? { album } : {}) };
		galleryAsked = asked;
		galleryNext = null;
		galleryLoadingMore = false;
		if (gallerySearchTimer) clearTimeout(gallerySearchTimer);
		gallerySearchTimer = setTimeout(() => readGalleryPage(asked), delay);
	};
	$: if (studioDataLoaded)
		queueGallerySearch(gallerySearchQuery.trim(), gallerySortBy === 'favorites', galleryOriginFilter, $playOn ? galleryAlbum : '');

	const moveToAlbum = async (image: GalleryImage, album: string) => {
		try {
			await setGalleryAlbum(localStorage.token, image.id, album as AlbumId);
			galleryWriteRevision++;
			galleryImages = galleryImages.filter((item) => item.id !== image.id);
		} catch (error) {
			console.warn('Failed to move the picture', error);
			toast.error('没换成，请再试一次');
		}
	};

	const loadMoreGallery = async () => {
		if (galleryLoadingMore || !galleryNext) return;
		const asked = galleryAsked;
		galleryLoadingMore = true;
		try {
			await readGalleryPage(asked, galleryNext);
		} finally {
			if (asked === galleryAsked) galleryLoadingMore = false;
		}
	};
	const loadMoreHistory = async () => {
		if (historyLoadingMore || !historyNext) return;
		historyLoadingMore = true;
		const revision = historyWriteRevision;
		const session = gallerySession;
		try {
			const page = await getImageStudioItemPage(localStorage.token, 'history', {
				limit: HISTORY_PAGE,
				before: historyNext
			});
			if (prepDestroyed || !sameSession(session) || revision !== historyWriteRevision) return;
			const seen = new Set(generationHistory.map((item) => item.id));
			generationHistory = [
				...generationHistory,
				...historyOf(page.items).filter((item) => !seen.has(item.id))
			];
			historyNext = page.next;
		} catch (error) {
			console.warn('Failed to load more of the history', error);
			toast.error($i18n.t('Failed to load'));
		} finally {
			historyLoadingMore = false;
		}
	};

	// Templates whole (a short list the chat composer reads too); the gallery and the history a
	// page at a time — they grow with every picture.
	const loadStudioData = async () => {
		let server: ImageStudioData;
		try {
			const [templates, gallery, history, rawAssets] = await Promise.all([
				getImageStudioItems(localStorage.token, 'template'),
				getImageStudioItemPage(localStorage.token, 'gallery', { limit: GALLERY_PAGE }),
				getImageStudioItemPage(localStorage.token, 'history', { limit: HISTORY_PAGE }),
				getImageStudioItems(localStorage.token, 'asset_card').catch(() => [])
			]);
			server = partitionImageStudioItems([...templates, ...gallery.items, ...history.items]);
			assetCards = normalizeAssetCardRows(rawAssets);
			assetCardsLoaded = true;
			galleryNext = gallery.next;
			historyNext = history.next;
		} catch (error) {
			console.warn('Failed to load image studio data', error);
			assetCardsLoaded = true;
			// Keep the page usable with whatever this browser still holds.
			applyStudioData(readLegacyStudioData());
			toast.error(
				$i18n.t(
					"Could not load your saved templates, gallery and history from the server. Showing this browser's local copy."
				)
			);
			return;
		}
		applyStudioData(server);
		await migrateLegacyStudioData(server);
	};

	const buildWorkbenchTemplateConfig = (): ImageTemplate['config'] => ({
		prompt: prompt.trim() || undefined,
		negativePrompt: negativePrompt.trim() || undefined,
		model: selectedModel || selectedModelRawId || undefined,
		// 自动 carries no frame; 故事版 / 宽屏 only their ratio; a custom size only its pixels
		size: usesNativeAspectRatioControls ? undefined : activeSize || undefined,
		aspectRatio: usesNativeAspectRatioControls
			? selectedAspectRatioOption || undefined
			: usingCustomSize
				? undefined
				: frameRatio || undefined,
		resolution: selectedResolution || undefined,
		steps: steps > 0 ? steps : undefined,
		numberOfImages: numberOfImages !== '1' ? numberOfImages : undefined,
		background: background !== 'auto' ? background : undefined,
		quality: showsQualityControl && quality !== 'auto' ? quality : undefined
	});

	// `update` overwrites the template the workbench was loaded from (same id and
	// createdAt, everything else from the current workbench); `new` always adds one.
	const saveTemplate = async (mode: 'new' | 'update' = 'new') => {
		const name = templateName.trim();
		if (!name) return;

		const existing = mode === 'update' ? loadedTemplate : null;
		const now = Date.now();
		const template: ImageGenerationTemplate = {
			id: existing?.id ?? `template_${now}_${Math.random().toString(36).substr(2, 9)}`,
			name,
			tags: templateTags
				.split(/[,，]/)
				.map((t) => t.trim())
				.filter(Boolean),
			createdAt: existing?.createdAt ?? now,
			updatedAt: now,
			config: buildWorkbenchTemplateConfig()
		};

		try {
			await upsertImageStudioItems(
				localStorage.token,
				toImageStudioItemForms('template', [template])
			);
			if (existing) {
				savedTemplates = replaceImageTemplate(savedTemplates, template);
				toast.success($i18n.t('Template updated'));
			} else {
				savedTemplates = [template, ...savedTemplates];
				toast.success($i18n.t('Template saved successfully'));
			}
			// The workbench now holds this template, so the next save can update it.
			loadedTemplateId = template.id;
		} catch (error) {
			console.warn('Failed to save template', error);
			toast.error($i18n.t('Failed to save template'));
		}
	};

	const openTemplateEditor = (template: ImageGenerationTemplate) => {
		editingTemplate = template;
		editName = template.name;
		editTags = template.tags.join(', ');
		editPrompt = template.config.prompt ?? '';
		editNegativePrompt = template.config.negativePrompt ?? '';
		showTemplateEditor = true;
	};

	const closeTemplateEditor = () => {
		showTemplateEditor = false;
		editingTemplate = null;
	};
	// Escape / backdrop close the modal through `show` alone; drop the draft too.
	$: if (!showTemplateEditor && editingTemplate) {
		editingTemplate = null;
	}

	const submitTemplateEdit = async () => {
		if (!editingTemplate || templateEditSaving) return;
		const updated = applyImageTemplateEdit(editingTemplate, {
			name: editName,
			tags: editTags,
			prompt: editPrompt,
			negativePrompt: editNegativePrompt
		});
		if (!updated) {
			toast.error($i18n.t('A template needs a name or a prompt'));
			return;
		}

		templateEditSaving = true;
		try {
			await upsertImageStudioItems(
				localStorage.token,
				toImageStudioItemForms('template', [updated])
			);
			savedTemplates = replaceImageTemplate(savedTemplates, updated);
			if (loadedTemplateId === updated.id) {
				templateName = updated.name;
				templateTags = updated.tags.join(', ');
			}
			toast.success($i18n.t('Template updated'));
			closeTemplateEditor();
		} catch (error) {
			console.warn('Failed to update template', error);
			toast.error($i18n.t('Failed to update template'));
		} finally {
			templateEditSaving = false;
		}
	};

	let promptTextarea: HTMLTextAreaElement;

	// Applies a template's prompt and settings. What the user already wrote stays, after the
	// template's prompt (see composeTemplatePrompt), and the caret goes to the end to go on writing.
	const loadTemplate = async (template: ImageGenerationTemplate) => {
		const config = template.config;
		prepared = null;
		prompt = composeTemplatePrompt(prompt, loadedTemplate?.config.prompt, config.prompt);
		loadedTemplateId = template.id;
		templateName = template.name;
		templateTags = template.tags.join(', ');

		if (config.negativePrompt) negativePrompt = config.negativePrompt;
		const templateFrame = imageFrameFromSettings(config.size, config.aspectRatio);
		if (templateFrame) {
			if (templateFrame.customSize) customSizeInput = templateFrame.customSize;
			frame = templateFrame.frame;
			frameFromTemplate = true;
		}
		if (config.aspectRatio) selectedAspectRatioOption = config.aspectRatio;
		// a template adds to the form: 对比 stays on, with the template's frame as a named one
		compareFrame = compareFrameFromSettings(config.size, config.aspectRatio) ?? compareFrame;
		if (config.resolution) selectedResolution = config.resolution;
		if (config.steps !== undefined) steps = config.steps;
		if (config.numberOfImages) numberOfImages = config.numberOfImages;
		if (config.background) background = config.background;
		if (config.quality) quality = config.quality;

		toast.success($i18n.t('Template loaded'));
		activeTab = 'workbench';
		await tick();
		if (promptTextarea) {
			promptTextarea.focus({ preventScroll: true });
			promptTextarea.setSelectionRange(prompt.length, prompt.length);
			promptTextarea.scrollTop = promptTextarea.scrollHeight;
		}
	};

	const loadTemplateById = (id: string) => {
		const template = savedTemplates.find((item) => item.id === id);
		if (template) void loadTemplate(template);
	};

	// One-tap templates above the prompt: the first few in the order the user keeps for image
	// prompts in chats (sortable in the template picker), the loaded one always among them.
	const QUICK_TEMPLATE_COUNT = 6;
	$: orderedTemplates = orderPrompts(
		sortImageTemplates(savedTemplates, 'recent').filter((template) =>
			Boolean(template.config.prompt?.trim())
		),
		$settings?.imagePromptOrder,
		(template) => template.id
	);
	$: quickTemplates = (() => {
		const top = orderedTemplates.slice(0, QUICK_TEMPLATE_COUNT);
		return loadedTemplate && !top.some((template) => template.id === loadedTemplate.id)
			? [loadedTemplate, ...top.slice(0, QUICK_TEMPLATE_COUNT - 1)]
			: top;
	})();
	// "系统架构图 · 服务与部署拓扑" → "系统架构图" on the chip; the full name is its tooltip.
	const shortTemplateName = (name: string) => name.split(' · ')[0].trim() || name;

	const importTemplatesFromFile = async (event: Event) => {
		const input = event.currentTarget as HTMLInputElement | null;
		const file = input?.files?.[0];
		if (input) input.value = '';
		if (!file) return;

		let incoming: ImageGenerationTemplate[] = [];
		try {
			incoming = normalizeImportedImageTemplates(JSON.parse(await file.text()));
		} catch (error) {
			console.warn('Failed to import templates', error);
		}
		if (incoming.length === 0) {
			toast.error($i18n.t('Invalid template file'));
			return;
		}

		const merged = mergeImageTemplates(savedTemplates, incoming);
		if (
			!(await persistStudioItems(
				toImageStudioItemForms('template', merged.templates.slice(0, merged.added))
			))
		) {
			return;
		}
		savedTemplates = merged.templates;
		toast.success(
			$i18n.t('Imported {{added}} templates, skipped {{skipped}} duplicates', {
				added: merged.added,
				skipped: merged.skipped
			})
		);
	};

	const exportTemplates = () => {
		const blob = new Blob([serializeImageTemplates(savedTemplates)], { type: 'application/json' });
		const url = URL.createObjectURL(blob);
		const anchor = document.createElement('a');
		anchor.href = url;
		anchor.download = `image-templates-${new Date().toISOString().slice(0, 10)}.json`;
		document.body.appendChild(anchor);
		anchor.click();
		anchor.remove();
		setTimeout(() => URL.revokeObjectURL(url), 1000);
	};

	const copyTemplatePrompt = async (template: ImageGenerationTemplate) => {
		if (!template.config.prompt) return;
		await copyToClipboard(template.config.prompt);
		toast.success($i18n.t('Copied'));
	};

	$: templateTagOptions = collectImageTemplateTags(savedTemplates);
	$: visibleTemplates = sortImageTemplates(
		filterImageTemplates(savedTemplates, { query: templateSearchQuery, tag: templateTagFilter }),
		templateSortBy
	);
	$: if (templateTagFilter && !templateTagOptions.some((option) => option.tag === templateTagFilter)) {
		templateTagFilter = '';
	}

	const deleteTemplate = async (id: string) => {
		try {
			await deleteImageStudioItem(localStorage.token, id);
			savedTemplates = savedTemplates.filter((t) => t.id !== id);
			if (loadedTemplateId === id) loadedTemplateId = null;
			if (editingTemplate?.id === id) closeTemplateEditor();
			toast.success($i18n.t('Template deleted'));
		} catch (error) {
			console.warn('Failed to delete template', error);
			toast.error($i18n.t('Failed to delete template'));
		}
	};

	const loadActiveTab = () => {
		try {
			const raw = localStorage.getItem(WORKSPACE_IMAGE_ACTIVE_TAB_KEY);
			if (isTabKey(raw)) {
				activeTab = raw;
			}
		} catch (error) {
			console.warn('Failed to load active tab', error);
		}
	};

	const saveActiveTab = (tab: TabKey) => {
		try {
			localStorage.setItem(WORKSPACE_IMAGE_ACTIVE_TAB_KEY, tab);
		} catch (error) {
			console.warn('Failed to save active tab', error);
		}
	};

	// The settings a run is recorded with, taken when it starts: a run picked up
	// again after a reload must not take whatever the form shows by then.
	const snapshotRunRecord = (): RunRecord => ({
		prompt: lastPrompt,
		negativePrompt: negativePrompt.trim() || undefined,
		model: selectedModelLabel,
		// what the chamber shows as asked (「自动」「竖版 2:3」); the pictures carry their real pixels
		size: usesNativeAspectRatioControls ? nativeRatioLabel : frameLabel,
		parameters: {
			modelId: selectedModel || undefined,
			size: usesNativeAspectRatioControls ? undefined : frameRequest.size,
			aspectRatio: usesNativeAspectRatioControls
				? selectedAspectRatioOption
				: frameRequest.aspect_ratio,
			resolution: showsResolutionControl ? selectedResolution : undefined,
			quality: showsQualityControl ? quality : undefined,
			steps: showsStepsControl ? steps : undefined,
			numberOfImages,
			background,
			outputFormat,
			references: referenceUrls.length ? [...referenceUrls] : undefined
		}
	});

	const historyDuration = (item: GenerationHistory) => {
		const seconds = Math.round(((item.completedAt ?? 0) - (item.createdAt ?? 0)) / 1000);
		return seconds >= 1 ? $i18n.t('{{seconds}}s', { seconds }) : '';
	};

	// Puts a past run's prompt and settings back on the workbench for another go.
	const reuseHistoryEntry = (item: GenerationHistory) => {
		if (preparing || loading || compareBusy) return;
		const params = item.parameters ?? {};
		// This is a replacement, not a template overlay. Never keep a reference,
		// enhanced draft, template association or hidden extra from the previous form (nor 对比).
		setCompareMode(false);
		prepEpoch++;
		prepared = null;
		prepJob = null;
		promptFeedback = '';
		loadedTemplateId = null;
		templateName = '';
		templateTags = '';
		frameFromTemplate = false;
		prompt = item.prompt ?? '';
		restoredPrompt = prompt.trim();
		restoredFrom = 'run';
		negativePrompt = item.negativePrompt ?? '';
		const model = findUniqueImageModelByIdentity(selectableImageModels, params.modelId || item.model).model;
		selectedModel = model ? getModelOptionValue(model) : '';
		selectedModelRawId = model?.id ?? '';
		selectedModelNeedsReselection = !model;
		const pastFrame = imageFrameFromSettings(params.size, params.aspectRatio);
		frame = pastFrame?.frame ?? 'auto';
		customSizeInput = pastFrame?.customSize ?? '';
		const nativeRatio = isKnownNativeAspectRatio(params.aspectRatio);
		// one the model does not draw goes back to 自动 (see nativeAspectRatioOptions)
		selectedAspectRatioOption = nativeRatio ? `${params.aspectRatio}`.trim() : 'auto';
		selectedResolution = params.resolution || '1k';
		quality = params.quality || 'auto';
		steps = typeof params.steps === 'number' ? params.steps : 0;
		numberOfImages = ['1', '2', '3', '4'].includes(String(params.numberOfImages)) ? String(params.numberOfImages) : '1';
		background = params.background || 'auto';
		outputFormat = params.outputFormat === 'gif' ? 'gif' : 'still';
		for (const ref of referenceImages) if (ref.preview) URL.revokeObjectURL(ref.preview);
		referenceImages = (Array.isArray(params.references) ? params.references : [])
			.filter((url: unknown): url is string => typeof url === 'string' && Boolean(url))
			.slice(0, MAX_REFERENCE_IMAGES)
			.map((url: string) => ({ url }));
		activeTab = 'workbench';
		if (!model) toast.info(trText('历史模型连接不可用，请重新选择模型。', 'Select a model: the original connection is unavailable.'));
		else if ((params.size || params.aspectRatio) && !pastFrame && !nativeRatio)
			toast.info(trText('历史画幅不可用，已恢复为自动。', 'The original frame is unavailable; using Auto.'));
		else toast.success($i18n.t('Settings restored from history'));
	};

	// 再画 from the gallery: the picture's prompt goes back in the box, with its model and frame
	// when they can be told (else the current model, 自动); nothing is drawn until 生成.
	const findModelByName = (name: string) => {
		const byIdentity = findUniqueImageModelByIdentity(selectableImageModels, name).model;
		if (byIdentity) return byIdentity;
		const wanted = name.toLowerCase();
		const labelled = modelOptions.filter((option) => option.label.toLowerCase() === wanted);
		return labelled.length === 1
			? (selectableImageModels.find((model) => getModelOptionValue(model) === labelled[0].value) ?? null)
			: null;
	};
	// The frame of a picture that exists, for the model that is going to draw: 自动 when it has none like it.
	const takeFrameOf = (
		size: string,
		target: ImageGenerationModel | null | undefined,
		tolerance?: number
	) => {
		if (target && (target.size_mode === 'aspect_ratio' || target.supports_resolution)) {
			const ratios = getNativeAspectRatioOptions(target)
				.map((option) => option.value)
				.filter((value) => value !== 'auto');
			selectedAspectRatioOption = closestRatio(size, ratios, tolerance) ?? 'auto';
			return;
		}
		const promptShape = getBuiltinImageEngine(target) === 'openai' || isOffiagyImageModel(target);
		const usable = IMAGE_FRAME_PRESETS.filter((preset) => preset.ratio && (preset.size || promptShape));
		const ratio = closestRatio(
			size,
			usable.map((preset) => preset.ratio ?? ''),
			tolerance
		);
		frame = usable.find((preset) => preset.ratio === ratio)?.id ?? 'auto';
		customSizeInput = '';
	};
	const redrawGalleryImage = async (image: GalleryImage | null) => {
		if (!image) return;
		if (preparing || loading || compareBusy) {
			toast.info(trText('这张还在画，画完再试。', 'Still drawing. Try again when it is done.'));
			return;
		}
		// a replacement like 复用 in the history: no reference, draft, template or 对比 of the form before
		setCompareMode(false);
		prepEpoch++;
		prepared = null;
		prepJob = null;
		promptFeedback = '';
		loadedTemplateId = null;
		templateName = '';
		templateTags = '';
		frameFromTemplate = false;
		prompt = image.prompt ?? '';
		restoredPrompt = prompt.trim();
		restoredFrom = 'run';
		negativePrompt = image.negativePrompt ?? '';
		for (const ref of referenceImages) if (ref.preview) URL.revokeObjectURL(ref.preview);
		referenceImages = [];
		const name = `${image.model ?? ''}`.trim();
		const model = name ? findModelByName(name) : null;
		if (model) {
			selectedModel = getModelOptionValue(model);
			selectedModelRawId = model.id ?? '';
			selectedModelNeedsReselection = false;
		}
		takeFrameOf(image.size, model ?? selectedModelMeta);
		activeTab = 'workbench';
		toast.success(
			confirmFirst
				? trText('提示词已放回工作台，点「确认生成」照原样再画；改了字会先增强。', 'The prompt is back on the workbench. Confirm to draw it again as it was; changed words are enhanced first.')
				: trText('提示词已放回工作台，点「生成」再画。', 'The prompt is back on the workbench. Press Generate to draw it again.')
		);
		await tick();
		if (promptTextarea) {
			promptTextarea.focus({ preventScroll: true });
			promptTextarea.setSelectionRange(prompt.length, prompt.length);
		}
	};

	/**
	 * 灵感库 → the workbench: the picture's prompt and frame, ready for 生成. The words that were in
	 * the box are replaced (撤回 brings them back); the user's model, 对比 and reference images stay,
	 * since many of these prompts are meant for a picture of one's own. It is not one of the user's
	 * templates: 存为模板 makes it one, with its title filled in.
	 */
	const useInspiration = async (item: InspirationItem) => {
		if (preparing) {
			toast.info(trText('提示词正在增强，等它好了再选。', 'The prompt is being enhanced. Pick one when it is done.'));
			return;
		}
		const before = {
			prompt,
			restoredPrompt,
			restoredFrom,
			prepared,
			negativePrompt,
			frame,
			frameFromTemplate,
			customSizeInput,
			selectedAspectRatioOption,
			compareFrame,
			loadedTemplateId,
			templateName,
			templateTags
		};
		prepEpoch++;
		prepared = null;
		prepJob = null;
		promptFeedback = '';
		loadedTemplateId = null;
		frameFromTemplate = false;
		templateName = item.title;
		templateTags = inspirationTags(item).join(', ');
		prompt = item.prompt;
		restoredPrompt = prompt.trim();
		restoredFrom = 'inspiration';
		negativePrompt = item.negative;
		takeFrameOf(inspirationSize(item), selectedModelMeta, INSPIRATION_RATIO_TOLERANCE);
		compareFrame = inspirationFrame(item)?.id ?? 'auto';
		activeTab = 'workbench';

		const undo = before.prompt.trim() && before.prompt.trim() !== item.prompt.trim()
			? {
					action: {
						label: trText('撤回', 'Undo'),
						onClick: () => {
							if (preparing) return;
							({
								prompt,
								restoredPrompt,
								restoredFrom,
								prepared,
								negativePrompt,
								frame,
								frameFromTemplate,
								customSizeInput,
								selectedAspectRatioOption,
								compareFrame,
								loadedTemplateId,
								templateName,
								templateTags
							} = before);
						}
					}
				}
			: {};
		if (item.needs_reference && !referenceImages.length) {
			toast.info(
				trText('已填进工作台。这条要配一张你的参考图，点「参考图」加上再生成。', 'On the workbench. This one works from a picture of yours: add it with “Reference” first.'),
				{ duration: 8000, ...undo }
			);
		} else if (item.has_blanks) {
			toast.info(
				trText('已填进工作台。括号里的词换成你自己的内容再生成。', 'On the workbench. Replace the words in brackets before you generate.'),
				{ duration: 8000, ...undo }
			);
		} else {
			toast.success(trText('提示词和画幅已填进工作台', 'The prompt and frame are on the workbench'), undo);
		}
		await tick();
		if (promptTextarea) {
			// from the top, without the keyboard: it is there to be read, 生成 is the next step
			promptTextarea.scrollTop = 0;
			promptTextarea.closest('[data-image-studio-composer]')?.scrollIntoView?.({ block: 'nearest' });
		}
	};

	const saveInspiration = async (item: InspirationItem): Promise<boolean> => {
		const template = inspirationTemplate(item);
		try {
			await upsertImageStudioItems(
				localStorage.token,
				toImageStudioItemForms('template', [template])
			);
		} catch (error) {
			console.warn('Failed to save an inspiration as a template', error);
			toast.error($i18n.t('Failed to save template'));
			return false;
		}
		savedTemplates = [template, ...savedTemplates];
		toast.success(trText('已存到提示词管理', 'Saved to your templates'));
		return true;
	};

	// Pictures drawn but not known to be filed; each can be filed again from its notice.
	let archiveQueue: ImageArchive[] = [];
	let archiving = new Set<string>();
	/** Before a filing is sent. What it returns puts the server's rows into the lists, unless they
	 * changed here meanwhile. */
	const startFiling = () => {
		const galleryRevision = galleryWriteRevision;
		const historyRevision = historyWriteRevision;
		return (result: { items: { id: string }[] }, { forms }: ImageArchive) => {
			const rows = partitionImageStudioItems(result.items);
			const ids = new Set([...forms, ...result.items].map((item) => item.id));
			if (galleryRevision === galleryWriteRevision) {
				galleryWriteRevision++;
				galleryImages = [
					...rows.gallery.filter((item) => !galleryDeleting.has(item.id)),
					...galleryImages.filter((item) => !ids.has(item.id))
				];
			} else {
				// A local star/delete landed after this archive read. Refresh the current query
				// rather than guessing ordering (or leaving the new picture out of the view).
				void readGalleryPage(galleryAsked);
			}
			if (historyRevision === historyWriteRevision) {
				generationHistory = [
					...rows.history.filter((item) => !historyDeleting.has(item.id)),
					...generationHistory.filter((item) => !ids.has(item.id))
				]
					.sort((a, b) => b.createdAt - a.createdAt)
					.slice(0, IMAGE_STUDIO_HISTORY_LIMIT);
			}
		};
	};

	const toggleFavorite = async (id: string) => {
		const image = galleryImages.find((entry) => entry.id === id);
		if (!image || favoritesSaving.has(id)) return;
		if (!sameSession(gallerySession)) {
			toast.info(trText('登录状态已变化，请刷新图库后再收藏。', 'Your session changed. Reload the gallery before updating favorites.'));
			return;
		}
		const favorite = !image.favorite;
		favoritesSaving = new Set(favoritesSaving).add(id);
		try {
			const exists = await setGalleryFavorite(gallerySession.token, id, favorite);
			if (!sameSession(gallerySession) || prepDestroyed) return;
			galleryWriteRevision++;
			if (exists) {
				galleryImages = galleryImages.map((entry) => entry.id === id ? { ...entry, favorite } : entry);
			} else {
				galleryImages = galleryImages.filter((entry) => entry.id !== id);
				toast.info(trText('这张图已不在图库中。', 'This image is no longer in the gallery.'));
			}
		} catch {
			if (sameSession(gallerySession) && !prepDestroyed) toast.error($i18n.t('Failed to sync to the server'));
		} finally {
			favoritesSaving.delete(id);
			favoritesSaving = new Set(favoritesSaving);
		}
	};

	// Removes one gallery picture or history entry. The image file itself stays: a chat or
	// another entry may still show it. The tile goes at once and the server is told after; if
	// that fails it comes back where it was.
	const deleteStudioItem = async (kind: 'gallery' | 'history', id: string) => {
		const list: { id: string }[] = kind === 'gallery' ? galleryImages : generationHistory;
		const index = list.findIndex((item) => item.id === id);
		if (index < 0) return;
		const removed = list[index];
		if (kind === 'gallery') {
			if (!sameSession(gallerySession)) {
				toast.info(trText('登录状态已变化，请刷新图库后再删除。', 'Your session changed. Reload the gallery before deleting.'));
				return;
			}
			galleryDeleting.add(id);
			galleryImages = galleryImages.filter((item) => item.id !== id);
		} else {
			historyDeleting.add(id);
			generationHistory = generationHistory.filter((item) => item.id !== id);
		}
		try {
			// false = not on the server (any more): gone either way.
			await deleteImageStudioItem(localStorage.token, id);
			if (kind === 'gallery') galleryWriteRevision++;
			else historyWriteRevision++;
		} catch (error) {
			if (kind === 'gallery' && (!sameSession(gallerySession) || prepDestroyed)) return;
			console.warn(`Failed to delete ${kind} item`, error);
			const putBack = <T extends { id: string }>(items: T[]) =>
				items.some((item) => item.id === id)
					? items
					: [...items.slice(0, index), removed as T, ...items.slice(index)];
			if (kind === 'gallery') galleryImages = putBack(galleryImages);
			else generationHistory = putBack(generationHistory);
			toast.error($i18n.t('Failed to delete'));
		} finally {
			if (kind === 'gallery') galleryDeleting.delete(id);
			else historyDeleting.delete(id);
		}
	};

	const clearHistory = async () => {
		if (!confirm($i18n.t('Are you sure you want to clear all history?'))) return;
		try {
			await clearImageStudioItems(localStorage.token, 'history');
			historyWriteRevision++;
			generationHistory = [];
			historyNext = null;
			toast.success($i18n.t('History cleared'));
		} catch (error) {
			console.warn('Failed to clear history', error);
			toast.error($i18n.t('Failed to clear history'));
		}
	};

	const handleComposerKeydown = (event: KeyboardEvent) => {
		if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && !loading) {
			event.preventDefault();
			void submitHandler();
		}
	};

	const syncSelectedModelWithAvailableModels = (models: ImageGenerationModel[]) => {
		const normalizedModels = models ?? [];
		const availableValues = new Set(
			normalizedModels.map((model) => getModelOptionValue(model)).filter(Boolean)
		);

		if (selectedModel && availableValues.has(selectedModel)) {
			selectedModelNeedsReselection = false;
			return;
		}

		const preferredSelectionValue = `${selectedModel ?? ''}`.trim();
		const preferredModelId = `${selectedModelRawId ?? ''}`.trim();
		let nextModel: ImageGenerationModel | null = null;

		if (preferredSelectionValue) {
			const resolvedSelection = findUniqueImageModelByIdentity(
				normalizedModels,
				preferredSelectionValue
			);
			if (resolvedSelection.ambiguous) {
				requireImageModelReselection(
					'This image workspace was saved in an older version with only the model name. Multiple connections now share that model. Please reselect the correct image model with its connection suffix.'
				);
				return;
			}
			nextModel = resolvedSelection.model;
		}

		if (!nextModel && preferredSelectionValue && preferredSelectionValue !== preferredModelId) {
			requireImageModelReselection(
				'The saved image model connection is no longer available. Please reselect the correct image model with its connection suffix.'
			);
			return;
		}

		if (!nextModel && preferredModelId) {
			const resolvedModel = findUniqueImageModelByIdentity(normalizedModels, preferredModelId);
			if (resolvedModel.ambiguous) {
				requireImageModelReselection(
					'This image workspace was saved in an older version with only the model name. Multiple connections now share that model. Please reselect the correct image model with its connection suffix.'
				);
				return;
			}
			nextModel = resolvedModel.model;

			if (!nextModel) {
				requireImageModelReselection(
					'The saved image model connection is no longer available. Please reselect the correct image model with its connection suffix.'
				);
				return;
			}
		}

		if (!nextModel && !preferredSelectionValue && !preferredModelId) {
			nextModel = pickDefaultImageModel(normalizedModels);
		}

		if (!nextModel) {
			selectedModel = '';
			selectedModelRawId = '';
			selectedModelNeedsReselection = false;
			return;
		}

		const nextValue = getModelOptionValue(nextModel);

		selectedModel = nextValue;
		selectedModelRawId = nextModel.id;
		selectedModelNeedsReselection = false;
	};

	const applyDefaultImageModel = (value: string) => {
		const model = value ? findUniqueImageModelByIdentity(imageModels, value).model : null;
		if (!model) return;
		selectedModel = getModelOptionValue(model);
		selectedModelRawId = model.id;
		selectedModelNeedsReselection = false;
	};

	const loadWorkspaceModels = async () => {
		loadError = null;
		const nextModels = await getImageGenerationModels(localStorage.token, {
			context: 'workspace',
			credentialSource: 'auto'
		}).catch((error) => {
			loadError = `${error ?? ''}`;
			return null;
		});

		imageModels = Array.isArray(nextModels) ? nextModels : [];
		syncSelectedModelWithAvailableModels(imageModels);
		workspaceNoModels = !loadError && imageModels.length === 0;
	};

	const loadImageModelSearchResults = async (query: string) => {
		const normalizedQuery = query.trim();
		const requestId = ++imageModelSearchRequestId;
		if (!normalizedQuery) {
			imageModelSearchResults = [];
			return;
		}

		const nextModels = await getImageGenerationModels(localStorage.token, {
			context: 'workspace',
			credentialSource: 'auto',
			search: normalizedQuery
		}).catch(() => null);

		if (requestId !== imageModelSearchRequestId || imageModelSearchQuery.trim() !== normalizedQuery) {
			return;
		}

		imageModelSearchResults = Array.isArray(nextModels) ? nextModels : [];
	};

	const handleModelSearch = (event: CustomEvent<{ value: string }>) => {
		const query = `${event.detail?.value ?? ''}`.trim();
		imageModelSearchQuery = query;

		if (imageModelSearchTimer) {
			clearTimeout(imageModelSearchTimer);
			imageModelSearchTimer = null;
		}

		if (!query) {
			imageModelSearchRequestId += 1;
			imageModelSearchResults = [];
			return;
		}

		imageModelSearchTimer = setTimeout(() => {
			void loadImageModelSearchResults(query);
		}, 250);
	};

	const handleModelChange = (event: CustomEvent<{ value: string }>) => {
		const nextValue = `${event.detail?.value ?? ''}`.trim();
		const nextModel =
			selectableImageModels.find((model) => getModelOptionValue(model) === nextValue) ?? null;
		const isBaseModel = imageModels.some((model) => getModelOptionValue(model) === nextValue);
		selectedModelSearchResult = nextModel && !isBaseModel ? nextModel : null;
	};

	const copyPromptHandler = async () => {
		const text = lastPrompt || prompt.trim();
		if (!text) return;

		const copied = await copyToClipboard(text);
		if (copied) {
			toast.success($i18n.t('Prompt copied'));
		}
	};

	// A new chat opens with this image in the message box and the studio's image
	// model selected (see image-handoff.ts).
	const sendImageToChat = async (url: string, name = '') => {
		const handoff = serializeChatImageHandoff(url, name, selectedModel || selectedModelRawId);
		if (!handoff) {
			toast.error($i18n.t('Only images saved here can be sent to a chat'));
			return;
		}
		try {
			sessionStorage.setItem(CHAT_IMAGE_HANDOFF_KEY, handoff);
		} catch {
			toast.error($i18n.t('Only images saved here can be sent to a chat'));
			return;
		}
		await goto('/');
	};

	// Hand over the output clicked, not the editor's prompt or its input references.
	let sendingToVideo = false;
	const sendImageToVideo = async (url: string) => {
		if (sendingToVideo) return;
		const id = imageFileIdFromUrl(url, window.location.origin);
		const ownerId = $user?.id;
		if (!id || !ownerId) {
			toast.error(trText('只能使用当前账号已保存的图片。', 'Choose an image saved to this account.'));
			return;
		}
		const stillHere = () => !prepDestroyed && ownerId === $user?.id;
		sendingToVideo = true;
		try {
			// Verify the original still belongs to this user. Never fetch its bytes or re-upload it.
			const file = ownedStudioImage(await getFileById(localStorage.token, id), id, ownerId);
			if (!stillHere()) return;
			if (!file) {
				toast.error(trText('找不到当前账号的原图，请换一张。', 'The original image is unavailable for this account. Choose another.'));
				return;
			}
			const storage = window.sessionStorage;
			if (!handOff(storage, {
				to: 'video', ownerId, from: { kind: 'studio', id: 'images', title: '' },
				files: [file]
			})) throw new Error('handoff unavailable');
			const entry = storage.getItem(HANDOFF_KEY);
			try {
				await goto(HANDOFF_PATH.video);
			} catch (error) {
				if (entry && entry === storage.getItem(HANDOFF_KEY)) storage.removeItem(HANDOFF_KEY);
				throw error;
			}
		} catch {
			if (stillHere())
				toast.error(trText('未能把这张图带到视频工作台，请检查原图是否可用后重试。', 'Could not send this image to the video studio. Check the original and try again.'));
		} finally {
			sendingToVideo = false;
		}
	};

	const openAlchemyForGallery = (image: GalleryImage | null) => {
		if (!image) return;
		previewOpen = false;
		void launch('alchemy', sortedGalleryImages, redrawGalleryImage, image);
	};

	$: previewActions = previewSrc
		? [
				...(previewGalleryImage
					? [
							{
								id: 'redraw',
								label: trText('再画', 'Draw again'),
								run: () => redrawGalleryImage(previewGalleryImage)
							},
							...($playOn && $user?.id
								? [
										{
											id: 'alchemy',
											label: trText('拆卡炼金', 'Alchemy cards'),
											run: () => openAlchemyForGallery(previewGalleryImage)
										}
									]
								: []),
							...(previewGalleryImage.compare
								? [
										{
											id: 'compare',
											label: trText('当时的对比', 'Its comparison'),
											run: () => void openCompareOf(previewGalleryImage?.compare?.row ?? '')
										}
									]
								: [])
						]
					: []),
				{
					id: 'chat',
					label: $i18n.t('Send to chat'),
					run: () => void sendImageToChat(previewSrc)
				},
				{
					id: 'reference',
					label: $i18n.t('Use as reference'),
					run: () => {
						addReferenceUrl(previewSrc);
						activeTab = 'workbench';
					}
				}
			]
		: [];

	const openPreview = (image: GeneratedImage, index: number) => {
		previewGalleryId = '';
		previewCompareId = '';
		previewSrc = image.url;
		previewAlt = `${$i18n.t('Generated image')} ${index + 1}`;
		previewOpen = true;
	};

	const downloadImage = (url: string, index: number) => {
		downloadImageFile(url, '', `generated-image-${index + 1}`).catch((error) =>
			toast.error($i18n.t(imageDownloadErrorKey(error)))
		);
	};

	const setLearnedConstraint = (constraint: LearnedImageConstraint | null) => {
		if (!constraint?.minPixels || !selectedModel) return;

		const previous = learnedConstraints[selectedModel];
		const nextMinPixels = Math.max(previous?.minPixels ?? 0, constraint.minPixels);

		learnedConstraints = {
			...learnedConstraints,
			[selectedModel]: {
				...previous,
				...constraint,
				minPixels: nextMinPixels
			}
		};
	};

	const buildToastDescription = (constraint: LearnedImageConstraint | null) => {
		const parts: string[] = [];

		if (constraint?.minPixels && activeSizeParsed) {
			parts.push(
				$i18n.t(
					'{{size}} has {{pixels}} pixels. This model currently requires at least {{minPixels}} pixels.',
					{
						size: activeSizeParsed.value,
						pixels: formatPixelCount(activeSizeParsed.pixels),
						minPixels: formatPixelCount(constraint.minPixels)
					}
				)
			);
		}

		if (constraint?.requestId) {
			parts.push(`${$i18n.t('Request ID')}: ${constraint.requestId}`);
		}

		return parts.join(' ');
	};

	const showSizeValidationToast = () => {
		if (!sizeValidation) return;

		toast.error(sizeValidation.title, {
			description: sizeValidation.description,
			duration: 6000
		});
	};

	// A frame picked by hand: in use from now on and remembered for the next visit.
	const pickFrame = (next: ImageFrameChoice) => {
		if (next === IMAGE_FRAME_CUSTOM) {
			customSizeInput =
				customSizeInput.trim() || preferredCustomSize || activeSize || WORKSPACE_IMAGE_SIZE_PRESETS[0];
			preferredCustomSize = parseImageSize(customSizeInput)?.value ?? preferredCustomSize;
		}
		frame = next;
		preferredFrame = next;
		frameFromTemplate = false;
	};


	const applyRecommendedSize = (size: string) => {
		const picked = imageFrameFromSettings(size, null);
		if (!picked) return;
		if (picked.customSize) customSizeInput = picked.customSize;
		pickFrame(picked.frame);
	};

	// A template let go (cleared, deleted): the frame it brought gives way to the user's own.
	$: if (!loadedTemplateId && frameFromTemplate) {
		frame = preferredFrame;
		customSizeInput = preferredCustomSize;
		frameFromTemplate = false;
	}

	const submitHandler = async () => {
		if (!pageOwner || pageOwner !== get(user)?.id) return;
		const trimmedPrompt = prompt.trim();
		if (!trimmedPrompt) {
			toast.error($i18n.t('Please enter a prompt'));
			return;
		}

		if (!compareMode && sizeValidation?.blocking) {
			showSizeValidationToast();
			return;
		}

		if (!canSubmit) {
			if (blockedReason) {
				toast.error(blockedReason);
			}
			return;
		}

		// 我来确认: the enhanced prompt goes into the box first; 确认生成 draws it
		if (promptPending) {
			if ((await runPrep()) === 'done') {
				toast.success('提示词已增强，看看输入框；满意就点「确认生成」');
			}
			return;
		}

		// Another tab, or the previous mount, may still own the single saved receipt.
		const existing = readPendingImageRun<ImageGenerationRequest, RunRecord>(localStorage, pageOwner);
		if (existing) {
			if (!isImageRunInFlight(existing.ownerId, existing.id)) await runGeneration(existing, true);
			else toast.info(trText('上一张图还在等待结果。', 'The previous image is still pending.'));
			return;
		}
		// …or the receipts of a 对比
		const waiting = readPendingCompareRuns<ImageGenerationRequest, RunRecord>(localStorage, pageOwner);
		if (waiting.length) {
			const free = waiting.filter((run) => !isImageRunInFlight(run.ownerId, run.id));
			if (free.length) resumeCompareRuns(free);
			else toast.info(trText('上一组对比还在等待结果。', 'The previous comparison is still pending.'));
			return;
		}
		const effectivePrompt = composeImagePromptWithAssets(trimmedPrompt, selectedAssetCards);
		lastPrompt = effectivePrompt;
		if (compareMode) {
			startCompare(effectivePrompt);
			return;
		}
		const runId = newImageRunId();
		const run: StudioRun = {
			ownerId: pageOwner,
			id: runId,
			startedAt: Date.now(),
			payload: buildImageRequest(runId, selectedModel, selectedModelMeta, selectedModelRawId, {
				prompt: effectivePrompt,
				references: referenceUrls,
				n: parseInt(numberOfImages) || 1,
				frame: frameRequest,
				aspectRatio: selectedAspectRatioOption,
				resolution: selectedResolution,
				steps,
				negativePrompt,
				background,
				quality,
				gif: outputFormat === 'gif'
			}),
			record: snapshotRunRecord()
		};
		// a single run takes the results area: a finished 对比 leaves it
		compareCells = [];
		await runGeneration(run);
	};

	// 自动: the shape is not known until the picture is there. A square place sits halfway
	// between a portrait and a landscape answer; the pictures then take their real shape.
	const ratioOf = requestRatio;
	const trText = (zh: string, en: string) => translateWithDefault($i18n, zh, en);
	const failRun = (run: StudioRun, text: string) => {
		if (runView?.id !== run.id) return;
		runView = {
			...runView,
			render: 'failed',
			endedAt: Date.now(),
			error: text,
			hint: imageGenerationErrorHint(classifyImageGenerationError(text), runView.references, trText)
		};
	};

	let pageOwner = '';
	let gallerySession: RunSession = { ownerId: '', token: '' };
	// Sending, picking up again and filing: image-runs.ts. This page shows it.
	const runs = createImageRuns({
		owner: () => pageOwner,
		signedIn: () => get(user)?.id,
		gone: () => prepDestroyed,
		filing: startFiling,
		titled: (ids, title, album) => {
			if (album && $playOn && !document.hidden) toast.success(`收进画册「${album}」`);
			const titled = new Set(ids);
			galleryImages = galleryImages.map((img) => (titled.has(img.id) ? { ...img, title } : img));
			generationHistory = generationHistory.map((item) =>
				titled.has(item.id) ? { ...item, title } : item
			);
		},
		archives: () => archiveQueue,
		setArchives: (archives) => (archiveQueue = archives),
		warnUnkept: () =>
			toast.warning(
				trText(
					'浏览器未能保存补存记录，请先留在本页。',
					'Browser storage is unavailable. Stay on this page to retry filing.'
				)
			),
		filingFailed: () => toast.error($i18n.t('Failed to sync to the server'))
	});
	const sameSession = runs.same;
	const sayUnverified = (run: StudioRun) => {
		if (runs.quiet(run.ownerId, run.id)) return;
		toast.error(
			trText(
				'未能确认生成任务所属账号，请刷新后重试。',
				'Could not confirm the account for this run. Reload to try again.'
			)
		);
	};

	const retryArchive = async (entry: ImageArchive) => {
		const session = runs.sessionFor(entry.ownerId);
		if (!sameSession(session) || archiving.has(entry.runId)) return;
		archiving = new Set([...archiving, entry.runId]);
		try {
			const save = await runs.fileAgain(session, entry);
			if (sameSession(session) && runView?.id === entry.runId) runView = { ...runView, save };
		} catch {
			if (sameSession(session))
				toast.error(
					trText('未能确认归档账号，请刷新后重试。', 'Could not verify the archiving account.')
				);
		} finally {
			archiving = new Set([...archiving].filter((id) => id !== entry.runId));
		}
	};

	const runGeneration = async (run: StudioRun, resume = false) => {
		if (!sameSession(runs.sessionFor(run.ownerId)) || loading) return;
		loading = true;
		const patchView = (patch: Partial<RunView>) => {
			if (runView?.id === run.id) runView = { ...runView, ...patch };
		};
		const quiet = () => runs.quiet(run.ownerId, run.id);
		try {
			await runs.execute(run, resume, {
				begin: () => {
					if (resume) {
						activeTab = 'workbench';
						toast.info($i18n.t('Picking up the image you started generating'));
					}
					openRunView(run);
				},
				drawn: (images) => {
					generatedImages = images;
					freshResults = true;
					// some of a batch failed: the server sends the pictures that were drawn
					const asked = Math.max(1, Number(run.payload.n) || 1);
					if (images.length < asked && !quiet())
						toast.warning(
							trText(
								`画好 ${images.length} 张，另外 ${asked - images.length} 张没画成。`,
								`${images.length} of ${asked} images were drawn; the rest failed.`
							)
						);
					// the slots of a batch keep one shape: the one really drawn
					const drawn = parseImageSize(images[0]?.size);
					patchView({
						render: 'done',
						endedAt: Date.now(),
						save: 'active',
						...(drawn ? { ratio: drawn.aspectValue } : {})
					});
				},
				filed: async (save) => {
					if (save) patchView({ save });
					if (prepDestroyed) return;
					await tick();
					resultsSectionElement?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
				},
				empty: () => {
					const text = $i18n.t(
						'Model returned an empty response. Try resending or switching models.'
					);
					if (!quiet()) toast.error(text);
					failRun(run, text);
				},
				failed: (error) => sayFailed(run, error, quiet()),
				waiting: (kept) => {
					// Do not write failed history, offer a fresh-id retry, or throw away the receipt.
					unconfirmed = kept;
					runView = null;
				},
				unverified: () => sayUnverified(run),
				settled: stopElapsedTimer
			});
		} finally {
			loading = false;
		}
	};

	/** Shows why a run failed (`quiet`: the page that took it up says it); returns the reason. */
	const sayFailed = (run: StudioRun, error: unknown, quiet: boolean): string => {
		const resolutionDetail = getModelResolutionDetail(error);
		if (resolutionDetail) {
			if (!quiet)
				requireImageModelReselection(
					resolutionDetail.code === MODEL_CONNECTION_AMBIGUOUS_CODE
						? 'This image workspace was saved in an older version with only the model name. Multiple connections now share that model. Please reselect the correct image model with its connection suffix.'
						: 'The saved image model connection is no longer available. Please reselect the correct image model with its connection suffix.'
				);
			const text = resolutionDetail.message || formatError(error);
			failRun(run, text);
			return text;
		}

		const learnedConstraint = extractImageConstraintFromError(error);
		setLearnedConstraint(learnedConstraint);
		const text = formatError(error);
		if (!quiet && learnedConstraint) {
			toast.error($i18n.t("Current size does not meet this model's requirement."), {
				description: buildToastDescription(learnedConstraint) || text,
				duration: 6000
			});
		} else if (!quiet) {
			toast.error(text);
		}
		failRun(run, text);
		return text;
	};

	const openRunView = (run: StudioRun) => {
		unconfirmed = null;
		generatedImages = [];
		lastRun = run;
		freshResults = false;
		runView = {
			id: run.id,
			model: run.record.model || String(run.payload.model ?? ''),
			size: run.record.size || String(run.payload.size ?? run.payload.aspect_ratio ?? ''),
			ratio: ratioOf(run.payload),
			count: Math.max(1, Number(run.payload.n) || 1),
			// 增强: the prompt sent is the one the enhancement wrote
			enhanced: !!prepared && prepared.result.idea.trim() === run.record.prompt.trim(),
			references: Boolean(run.payload.image_url || run.payload.image_urls?.length),
			startedAt: run.startedAt,
			endedAt: null,
			render: 'active',
			save: 'pending',
			error: '',
			hint: ''
		};
		lastPrompt = run.record.prompt;
		generationStartedAt = run.startedAt;
		elapsedSeconds = Math.floor((Date.now() - generationStartedAt) / 1000);
		stopElapsedTimer();
		elapsedTimer = setInterval(() => {
			elapsedSeconds = Math.floor((Date.now() - generationStartedAt) / 1000);
		}, 1000);
	};

	const forgetUnconfirmed = () => {
		if (
			!unconfirmed ||
			!confirm(
				trText(
					'不再等这张图？这不会取消生成；重新出图可能会多计一次费用。',
					'Stop waiting for this image? This does not cancel it. Drawing again may cost you a second time.'
				)
			)
		)
			return;
		clearPendingImageRun(localStorage, unconfirmed.ownerId, unconfirmed.id);
		unconfirmed = null;
		lastRun = null;
	};

	// 重试 from the chamber: the same request again (a new run id), or without its reference
	// images — what the chat's failed image offers too
	$: offiagyFallbackModel =
		(rememberedModelPrefs.selectionKey
			? selectableImageModels.find(
					(model) =>
						!isOffiagyImageModel(model) &&
						getModelOptionValue(model) === rememberedModelPrefs.selectionKey
				)
			: null) ??
		selectableImageModels.find((model) => !isOffiagyImageModel(model)) ??
		null;
	$: offiagyFallbackLabel = offiagyFallbackModel
		? getModelDisplayParts(
				offiagyFallbackModel as { id?: string; name?: string; connection_name?: string }
			).base ||
			getModelLabel(offiagyFallbackModel) ||
			'gpt-image'
		: 'gpt-image';
	$: canRetryOffiagyWithFallback = Boolean(
		lastRun && lastRun.payload.model === OFFIAGY_IMAGE_MODEL_ID && offiagyFallbackModel
	);

	const retryRun = async (withoutReferences = false) => {
		if (!lastRun || !promptFlow || loading) return;
		const id = newImageRunId();
		const payload: ImageGenerationRequest = { ...lastRun.payload, client_request_id: id };
		let record = lastRun.record;
		if (withoutReferences) {
			delete payload.image_url;
			delete payload.image_urls;
			record = { ...record, parameters: { ...record.parameters, references: undefined } };
		}
		const run: StudioRun = { ownerId: lastRun.ownerId, id, startedAt: Date.now(), payload, record };
		await runGeneration(run);
	};

	const retryWithFallbackModel = async () => {
		if (!lastRun || !promptFlow || loading || !offiagyFallbackModel) return;
		const target = offiagyFallbackModel;
		const targetValue = getModelOptionValue(target);
		const targetLabel =
			modelOptions.find((option) => option.value === targetValue)?.label ?? getModelLabel(target);
		selectedModel = targetValue;
		selectedModelRawId = target.id ?? '';
		const id = newImageRunId();
		const payload: ImageGenerationRequest = {
			...lastRun.payload,
			client_request_id: id,
			model: targetValue || target.id || undefined,
			model_ref: target.model_ref ?? undefined,
			credential_source:
				target.source === 'personal' || target.source === 'shared' ? target.source : undefined,
			connection_index: target.connection_index ?? undefined
		};
		const record: RunRecord = {
			...lastRun.record,
			model: targetLabel,
			parameters: { ...lastRun.record.parameters, modelId: targetValue || undefined }
		};
		const run: StudioRun = { ownerId: lastRun.ownerId, id, startedAt: Date.now(), payload, record };
		await runGeneration(run);
	};

	// --- 对比 (utils/image-compare.ts): several models, one picture each, sent together ---------
	// Each model is its own run — own id, receipt, clock, failure and filing — under the same rules
	// as a single run (a lost connection reads the receipt; an unconfirmed answer is no failure).
	type StudioCompareCell = CompareCell<StudioRun>;
	let compareMode = false;
	let compareModels: string[] = [];
	// remembered for the next 对比 (offiagy never is, as for the single model)
	let rememberedCompareModels: string[] = [];
	let compareFrame: ImageFrameId = 'auto';
	let compareCells: StudioCompareCell[] = [];
	let compareFresh = false;
	let compareNow = Date.now();
	let compareTimer: ReturnType<typeof setInterval> | null = null;

	// 蒙眼选 (orbit/blind.ts): with 游戏点缀 on, the names of a row wait until one is picked. Which row
	// that is, whether all its pictures were there once, and how it ended.
	let blindRow = '';
	let blindLit = false;
	let blindEnd: BlindEnd | null = null;
	/** said to the server, which keeps it on the pictures for every device */
	let blindTold = false;
	/** opened again after it was settled: nothing of it counts twice */
	let blindOld = false;
	const coverCompare = (groups: (string | undefined)[]) => {
		// two rows picked up together are no one choice
		blindRow = ($playOn && new Set(groups).size === 1 && groups[0]) || '';
		blindLit = false;
		blindTold = false;
		blindOld = false;
		blindEnd = blindRow ? blindEnded(blindRow) : null;
	};
	const finishBlind = (end: BlindEnd) => {
		if (!blindRow || blindEnd !== null) return;
		blindEnd = end;
		endBlind(blindRow, end);
		// a picture open large says its name from now on
		if (previewCompareId) showCompareShot(previewCompareId);
	};
	$: compareDrawn = compareCells.filter((cell) => cell.state === 'done').length;
	$: if (blindRow && !blindLit && compareCells.length && compareCells.every((cell) => cell.state === 'done' || cell.state === 'failed'))
		blindLit = true;
	// one picture alone is nothing to pick from
	$: blindOn = !!blindRow && $playOn && compareCells.length > 1 && blindEnd !== 'peek' && !(blindLit && compareDrawn < 2 && !compareBusy);
	$: compareCover = blindOn && blindEnd === null ? { lit: blindLit } : null;
	$: compareOrder = blindOn ? blindOrder(blindRow, compareCells.length) : compareCells.map((_, i) => i);
	$: blindFiled = compareCells.filter((cell) => cell.state === 'done' && (cell.save === 'done' || cell.save === 'handled'));
	// the gallery's rows are what the themes are counted from: written once all of them are there
	$: if (blindRow && blindEnd !== null && !blindTold && compareDrawn > 1 && blindFiled.length === compareDrawn && !compareBusy) tellBlind(blindEnd);
	const tellBlind = (end: BlindEnd) => {
		blindTold = true;
		const shown = blindFiled.map((cell) => ({ id: `gallery_workbench_${cell.run.id}_0`, model: cell.value, slot: cell.run.group?.slot }));
		const won = shown.find((cell) => cell.slot === end)?.id ?? null;
		void keepComparePick(
			localStorage.token,
			blindRow,
			shown.map(({ id, model }) => ({ id, model })),
			won,
			won ? 'won' : end === 'peek' || end === 'tie' ? end : 'none'
		).catch(() => {});
	};
	$: blindWinner = blindOn && typeof blindEnd === 'number' ? compareCells.findIndex((cell) => cell.run.group?.slot === blindEnd) : -1;

	$: compareOffered = modelOptions.map((option) => option.value);
	$: canCompare = modelOptions.length >= COMPARE_MIN_MODELS;
	$: if (compareMode && !canCompare) compareMode = false;
	$: compareChosen = compareModels.filter((value) => compareOffered.includes(value));
	$: compareMetas = compareChosen.map((value) => ({
		value,
		meta: selectableImageModels.find((model) => getModelOptionValue(model) === value) ?? null,
		label: modelOptions.find((option) => option.value === value)?.label ?? value
	}));
	$: if (compareMode)
		rememberedCompareModels = compareMetas.filter((item) => !isOffiagyImageModel(item.meta)).map((item) => item.value);
	$: compareNames = compareMetas.map((item) => item.label).join('、');
	$: compareOffersTransparent = compareMetas.some((item) => imageModelTraits(item.meta).transparent);
	// how each model takes the frame (and the transparent background), when not as asked
	$: compareNotes = compareMetas
		.map((item) => ({
			label: item.label,
			note: buildCompareRequest('', item.value, item.meta, {
				prompt: '',
				references: [],
				frame: compareFrame,
				transparent: compareOffersTransparent && background === 'transparent'
			}, trText).note
		}))
		.filter((item) => item.note);
	$: compareBusy = compareCells.some((cell) => cell.state === 'active');
	$: compareUnknown = compareCells.some((cell) => cell.state === 'unknown');
	$: if (compareBusy && !compareTimer) {
		compareNow = Date.now();
		compareTimer = setInterval(() => (compareNow = Date.now()), 1000);
	} else if (!compareBusy && compareTimer) {
		clearInterval(compareTimer);
		compareTimer = null;
		compareNow = Date.now();
	}

	const setCompareMode = (on: boolean) => {
		if (on === compareMode || (on && !canCompare)) return;
		if (on) {
			compareModels = initialCompareModels(selectedModel, rememberedCompareModels, compareOffered);
			// the frame in use, as one of the named frames (a custom size has none: 自动)
			compareFrame = usesNativeAspectRatioControls
				? (IMAGE_FRAME_PRESETS.find((preset) => preset.ratio === selectedAspectRatioOption)?.id ?? 'auto')
				: frame === IMAGE_FRAME_CUSTOM
					? 'auto'
					: frame;
		}
		compareMode = on;
	};

	const pickCompareModel = (value: string) => {
		if (!compareChosen.includes(value) && compareChosen.length >= COMPARE_MAX_MODELS) {
			toast.info(trText(`对比最多 ${COMPARE_MAX_MODELS} 个模型。`, `At most ${COMPARE_MAX_MODELS} models.`));
			return;
		}
		compareModels = toggleCompareModel(compareChosen, value);
	};

	const compareRecord = (payload: ImageGenerationRequest, model: string, size: string): RunRecord => ({
		prompt: payload.prompt,
		negativePrompt: payload.negative_prompt,
		model,
		size,
		parameters: {
			modelId: String(payload.model ?? '') || undefined,
			size: payload.size,
			aspectRatio: payload.aspect_ratio,
			resolution: payload.resolution,
			quality: payload.quality,
			steps: payload.steps,
			numberOfImages: '1',
			background: payload.background ?? 'auto',
			outputFormat: 'still',
			references: payload.image_urls?.length ? [...payload.image_urls] : undefined
		}
	});

	const compareCellOf = (run: StudioRun): StudioCompareCell => ({
		run,
		value: String(run.record.parameters?.modelId ?? run.payload.model ?? ''),
		label: run.record.model || String(run.payload.model ?? ''),
		note: run.group?.note ?? '',
		sizeLabel: run.record.size,
		ratio: requestRatio(run.payload),
		state: 'active',
		images: [],
		error: '',
		hint: '',
		save: 'pending',
		startedAt: run.startedAt,
		endedAt: null
	});

	const patchCompareCell = (id: string, patch: Partial<StudioCompareCell>) => {
		compareCells = compareCells.map((cell) => (cell.run.id === id ? { ...cell, ...patch } : cell));
	};

	const failCompareCell = (run: StudioRun, text: string) =>
		patchCompareCell(run.id, {
			state: 'failed',
			endedAt: Date.now(),
			error: text,
			hint: imageGenerationErrorHint(
				classifyImageGenerationError(text),
				Boolean(run.payload.image_url || run.payload.image_urls?.length),
				trText
			)
		});

	// rejoin: picked up on mount even while the previous mount still waits for it (see onMount)
	const runCompareCell = async (run: StudioRun, resume: boolean, rejoin = false) => {
		if (
			!sameSession(runs.sessionFor(run.ownerId)) ||
			(!rejoin && isImageRunInFlight(run.ownerId, run.id))
		)
			return;
		await runs.execute(run, resume, {
			begin: () =>
				patchCompareCell(run.id, {
					state: 'active',
					startedAt: run.startedAt,
					endedAt: null,
					error: '',
					hint: ''
				}),
			drawn: (images) => {
				const drawn = parseImageSize(images[0]?.size);
				compareFresh = true;
				patchCompareCell(run.id, {
					state: 'done',
					images,
					endedAt: Date.now(),
					save: 'active',
					...(drawn ? { ratio: drawn.aspectValue } : {})
				});
			},
			filed: (save) => {
				if (save) patchCompareCell(run.id, { save });
			},
			empty: () =>
				failCompareCell(
					run,
					$i18n.t('Model returned an empty response. Try resending or switching models.')
				),
			failed: (error) => {
				const text = getModelResolutionDetail(error)?.message || formatError(error);
				failCompareCell(run, text);
				return text;
			},
			// not a failure: kept to be asked again, never drawn again by itself
			waiting: (kept) => patchCompareCell(run.id, { state: 'unknown', run: kept, endedAt: null }),
			unverified: () => {
				sayUnverified(run);
				// a picked-up run keeps its receipt; a fresh one was never sent
				if (resume) patchCompareCell(run.id, { state: 'unknown', endedAt: null });
				else
					failCompareCell(
						run,
						trText('未能确认账号，没有发出。', 'Not sent: the account could not be confirmed.')
					);
			}
		});
	};

	const startCompare = (text: string) => {
		const groupId = newImageRunId();
		const startedAt = Date.now();
		const settings = {
			prompt: text,
			references: referenceUrls,
			frame: compareFrame,
			transparent: compareOffersTransparent && background === 'transparent',
			negativePrompt,
			quality,
			steps,
			resolution: selectedResolution
		};
		const runs = compareMetas.map(({ value, meta, label }, slot): StudioRun => {
			const id = newImageRunId();
			const { payload, sizeLabel, note } = buildCompareRequest(id, value, meta, settings, trText);
			return {
				ownerId: pageOwner,
				id,
				startedAt,
				payload,
				record: compareRecord(payload, label, sizeLabel),
				group: { id: groupId, slot, ...(note ? { note } : {}) }
			};
		});
		runView = null;
		generatedImages = [];
		compareFresh = false;
		coverCompare([groupId]);
		compareCells = runs.map(compareCellOf);
		for (const run of runs) void runCompareCell(run, false);
	};

	// picked up after a reload (or from 生成 while their receipts wait): each asks its own receipt
	const resumeCompareRuns = (runs: StudioRun[], rejoin = false) => {
		activeTab = 'workbench';
		if (!loading) {
			runView = null;
			generatedImages = [];
		}
		lastPrompt = runs[0]?.record.prompt ?? lastPrompt;
		compareFresh = false;
		coverCompare(runs.map((run) => run.group?.id));
		compareCells = runs.map(compareCellOf);
		toast.info($i18n.t('Picking up the image you started generating'));
		for (const run of runs) void runCompareCell(run, true, rejoin);
	};

	// 重试: only this model again, a new id
	// 最近的对比 (RecentCompares.svelte): a row opened again from the gallery, on any device
	let showCompares = false;
	const openKeptCompare = (kept: KeptCompare) => {
		if (loading || compareBusy) {
			toast.info(trText('这次还在出图，出完再看以前的对比。', 'Still drawing. Open an earlier comparison afterwards.'));
			return;
		}
		showCompares = false;
		previewOpen = false;
		activeTab = 'workbench';
		runView = null;
		generatedImages = [];
		lastPrompt = kept.prompt;
		compareFresh = false;
		const cells = kept.pictures.map((picture): StudioCompareCell => {
			const id = picture.id.replace(/^gallery_workbench_/, '').replace(/_0$/, '');
			const payload = { client_request_id: id, prompt: kept.prompt, model: picture.model };
			const cell = compareCellOf({
				ownerId: pageOwner,
				id,
				startedAt: kept.at,
				payload,
				record: { prompt: kept.prompt, model: picture.label, size: picture.size, parameters: { modelId: picture.model } },
				group: { id: kept.row, slot: picture.slot }
			});
			const drawn = parseImageSize(picture.size);
			return { ...cell, state: 'done', save: 'done', images: [{ url: picture.url, size: picture.size }], ...(drawn ? { ratio: drawn.aspectValue } : {}) };
		});
		coverCompare([kept.row]);
		if (blindRow && kept.end !== null) {
			blindTold = true;
			blindEnd = kept.end;
		}
		blindOld = blindEnd !== null;
		compareCells = cells;
		void tick().then(() => resultsSectionElement?.scrollIntoView?.({ behavior: 'smooth', block: 'start' }));
	};
	const openCompareOf = async (row: string) => {
		try {
			const kept = (await getKeptCompares(localStorage.token, row)).rows[0];
			if (kept) openKeptCompare(kept);
			else toast.info(trText('同一次的别的图已经删了，没有可以对着看的。', 'The other pictures of that comparison are gone.'));
		} catch {
			toast.error(trText('没打开，请稍后再试。', 'Could not open it. Try again later.'));
		}
	};

	const retryCompareCell = (index: number) => {
		const cell = compareCells[index];
		if (!cell || cell.state !== 'failed' || !promptFlow) return;
		const id = newImageRunId();
		const run: StudioRun = {
			...cell.run,
			id,
			startedAt: Date.now(),
			unconfirmed: undefined,
			payload: { ...cell.run.payload, client_request_id: id }
		};
		compareCells = compareCells.map((item, i) => (i === index ? compareCellOf(run) : item));
		void runCompareCell(run, false);
	};

	const checkCompareCell = (index: number) => {
		const cell = compareCells[index];
		if (!cell || cell.state !== 'unknown') return;
		patchCompareCell(cell.run.id, { state: 'active' });
		void runCompareCell(cell.run, true);
	};

	const forgetCompareCell = (index: number) => {
		const cell = compareCells[index];
		if (
			!cell ||
			cell.state !== 'unknown' ||
			!confirm(
				trText(
					'不再等这张图？这不会取消生成；重新出图可能会多计一次费用。',
					'Stop waiting for this image? This does not cancel it. Drawing again may cost you a second time.'
				)
			)
		)
			return;
		clearPendingCompareRun(localStorage, cell.run.ownerId, cell.run.id);
		patchCompareCell(cell.run.id, {
			state: 'failed',
			endedAt: null,
			error: trText('已不再等这张图。', 'No longer waiting for this image.'),
			hint: ''
		});
	};

	// 以后用它: 对比 off, this model picked (remembered as any pick is; offiagy for this visit only)
	const adoptCompareModel = (index: number) => {
		const cell = compareCells[index];
		const model = cell ? selectableImageModels.find((item) => getModelOptionValue(item) === cell.value) : null;
		if (!cell || !model) {
			toast.error(trText('这个模型现在不可用。', 'This model is unavailable now.'));
			return;
		}
		selectedModel = cell.value;
		selectedModelRawId = model.id ?? '';
		selectedModelNeedsReselection = false;
		setCompareMode(false);
		toast.success(trText(`以后用 ${cell.label} 出图`, `${cell.label} from now on`));
	};

	$: compareShots = compareOrder.flatMap((index, place) => {
		const cell = compareCells[index];
		if (cell?.state !== 'done' || (compareCover && !compareCover.lit)) return [];
		const label = compareCover ? `${place + 1} 号` : cell.label;
		return cell.images.map((image, i) => ({ id: `${cell.run.id}:${i}`, url: image.url, label }));
	});
	const showCompareShot = (id: string) => {
		const shot = compareShots.find((item) => item.id === id);
		if (!shot) return;
		previewGalleryId = '';
		previewCompareId = id;
		previewSrc = shot.url;
		previewAlt = shot.label;
		previewOpen = true;
	};
	$: previewCompareIndex = previewCompareId ? compareShots.findIndex((shot) => shot.id === previewCompareId) : -1;
	$: previewCaption = previewCompareIndex >= 0 ? compareShots[previewCompareIndex].label : '';

	$: compareSteps = (
		compareCells.length
			? [
					...(compareEnhanced ? [{ key: 'enhance', label: '增强提示词', state: 'done' }] : []),
					{ key: 'submit', label: '提交', state: 'done' },
					{
						key: 'render',
						label: '渲染',
						state: compareBusy
							? 'active'
							: compareCells.every((cell) => cell.state === 'failed')
								? 'failed'
								: 'done',
						meter: {
							done: compareCells.filter((cell) => cell.state === 'done').length,
							total: compareCells.length
						}
					},
					{
						key: 'save',
						label: '入图库',
						state: compareCells.some((cell) => cell.save === 'active')
							? 'active'
							: compareCells.some((cell) => cell.save === 'failed')
								? 'failed'
								: compareCells.some((cell) => cell.save === 'done' || cell.save === 'handled')
									? 'done'
									: 'pending'
					}
				]
			: []
	) as RunStep[];
	$: compareEnhanced = !!prepared && prepared.result.idea.trim() === lastPrompt.trim();
	$: compareTone = (
		compareBusy || compareCells.some((cell) => cell.save === 'active')
			? 'moving'
			: compareCells.some((cell) => cell.state !== 'done' || cell.save === 'failed')
				? 'attention'
				: 'done'
	) as RunTone;

	// the chamber's rail and read-outs: only the stages this run really has
	$: chamberSteps = (
		runView
			? [
					...(runView.enhanced ? [{ key: 'enhance', label: '增强提示词', state: 'done' }] : []),
					{ key: 'submit', label: '提交', state: 'done' },
					{
						key: 'render',
						label: '渲染',
						state: runView.render === 'active' ? 'active' : runView.render === 'done' ? 'done' : 'failed',
						...(runView.count > 1
							? { meter: { done: runView.render === 'done' ? generatedImages.length : 0, total: runView.count } }
							: {})
					},
					{
						key: 'save',
						label: '入图库',
						state: ['done', 'handled'].includes(runView.save) ? 'done' : runView.save === 'active' ? 'active' : runView.save === 'failed' ? 'failed' : 'pending'
					}
				]
			: []
	) as RunStep[];
	$: chamberLive = !!runView && (runView.render === 'active' || runView.save === 'active');
	$: chamberTone = (
		!runView
			? 'waiting'
			: chamberLive
				? 'moving'
				: runView.render === 'failed' || runView.save === 'failed'
					? 'attention'
					: 'done'
	) as RunTone;
	$: chamberSeconds = runView
		? runView.render === 'active'
			? elapsedSeconds
			: runView.endedAt
				? Math.max(0, Math.round((runView.endedAt - runView.startedAt) / 1000))
				: null
		: null;
	$: chamberTelemetry = (
		runView
			? [
					{
						key: 'stage',
						label: '阶段',
						value:
							runView.render === 'active'
								? '渲染中'
								: runView.render === 'failed'
									? '失败'
									: runView.save === 'active'
										? '入图库中'
										: runView.save === 'failed'
											? '没存进图库'
											: runView.save === 'handled' ? '已入过图库' : '已入图库',
						lamp: chamberTone,
						tone: chamberTone === 'attention' ? 'attention' : 'hue'
					},
					{
						key: 'now',
						label: runView.render === 'active' ? '当前动作' : runView.render === 'failed' ? '原因' : '完成',
						value:
							runView.render === 'active'
								? `在等 ${runView.model || '模型'} 出图`
								: runView.render === 'failed'
									? runView.error
									: `出了 ${generatedImages.length} 张${runView.save === 'done' ? '，已存进图库' : runView.save === 'handled' ? '，之前已入过图库' : ''}`,
						wide: true,
						live: runView.render === 'active',
						...(runView.render === 'failed' ? { tone: 'attention' } : {}),
						valueAttrs: { 'data-image-studio-now': true }
					},
					...(chamberSeconds !== null
						? [
								{
									key: 'clock',
									label: runView.render === 'active' ? '已等' : '用时',
									value: `${chamberSeconds}s`,
									num: true,
									attrs: { 'data-image-studio-clock': true }
								}
							]
						: []),
					...(runView.render === 'active' && lastRunSeconds > 0
						? [{ key: 'last', label: '上次用时', value: `${lastRunSeconds}s`, num: true }]
						: []),
					{ key: 'size', label: '画幅', value: runView.size, num: true },
					{
						key: 'count',
						label: '张数',
						value: runView.render === 'done' ? `${generatedImages.length}/${runView.count}` : String(runView.count),
						num: true
					}
				]
			: []
	) as TelemetryItem[];
	$: chamberItems = runView
		? runView.render === 'done'
			? generatedImages.map((image) => ({ state: 'ready' as const, image }))
			: Array.from({ length: runView.count }, (_, i) =>
					runView?.render === 'failed'
						? { state: 'failed' as const, error: i === 0 ? runView.error : '', hint: i === 0 ? runView.hint : '' }
						: { state: 'rendering' as const }
				)
		: [];

	let studioOrigin: HandoffOrigin | null = null;
	// the dock (workspace layout) takes the prompt, and the reference images that are files on
	// this server, to another mode
	const REFERENCE_FILE = /\/files\/([A-Za-z0-9_-]{1,128})\/content$/;
	afterUpdate(() =>
		setModeDraft('studio', prompt, {
			from: studioOrigin,
			files: referenceImages
				.map((ref) => ref.url?.match(REFERENCE_FILE)?.[1])
				.filter((id): id is string => !!id)
				.map((id) => ({ id, name: 'reference', type: 'image' as const }))
		})
	);

	// A link with ?tab= followed while this page is open (the sidebar's 生图 from the gallery):
	// SvelteKit keeps the page, so onMount does not read the address again.
	afterNavigate(({ from, to }) => {
		if (!from || !to || from.url.pathname !== to.url.pathname) return;
		const requested = to.url.searchParams.get('tab');
		if (isTabKey(requested)) {
			activeTab = requested;
			linkedImage=to.url.searchParams.get('item')??'';
			if (requested === 'gallery' && to.url.searchParams.has('q')) {
				gallerySortBy = 'recent';
				gallerySearchQuery = to.url.searchParams.get('q') ?? '';
			}
		}
	});

	onMount(async () => {
		pageOwner = $user?.id || '';
		const cancelledPrep = cancelReceipt.restore();
		if (cancelledPrep && !prompt.trim()) prompt = cancelledPrep.original;
		gallerySession = { ownerId: pageOwner, token: localStorage.token };
		warp(520);
		loadWorkspacePrefs();
		void loadPromptFlow();
		loadActiveTab();
		// `/workspace/images?tab=prompts` (linked from the chat composer) wins over
		// the remembered tab.
		const requestedTab = new URLSearchParams(window.location.search).get('tab');
		if (isTabKey(requestedTab)) {
			activeTab = requestedTab;
			linkedImage=new URLSearchParams(window.location.search).get('item')??'';
			if (requestedTab === 'gallery') gallerySearchQuery = new URLSearchParams(window.location.search).get('q') ?? '';
		}
		// "Open in the image studio" from a chat: the image becomes a reference and the
		// prompt that made it is filled in. The address is cleaned so a reload does not
		// add it again.
		const studioRequest = readStudioRequest(window.location.search, window.location.origin);
		if (studioRequest.fileId) {
			addReferenceUrl(`${WEBUI_API_BASE_URL}/files/${studioRequest.fileId}/content`);
			if (studioRequest.prompt && !prompt.trim()) prompt = studioRequest.prompt;
			activeTab = 'workbench';
			toast.success($i18n.t('Opened from a chat: the image is a reference'));
			try {
				replaceState('/workspace/images?tab=workbench', {});
			} catch {
				// Router not ready: the reference is already on the workbench.
			}
		}
		// 「交给… 生图工作台」 from a chat's + menu: the draft is the prompt, its images references.
		const incoming = takeHandoff(typeof sessionStorage === 'undefined' ? null : sessionStorage, 'studio', { ownerId: pageOwner });
		if (incoming) {
			for (const f of incoming.files.filter((f) => f.type === 'image')) {
				addReferenceUrl(`${WEBUI_API_BASE_URL}/files/${f.id}/content`);
			}
			if (incoming.text && !prompt.trim()) prompt = incoming.text;
			studioOrigin = incoming.from;
			activeTab = 'workbench';
		}
		preferencesReady = true;

		const allowed =
			$user?.role === 'admin' || Boolean($user?.permissions?.features?.image_generation);
		if (!allowed) {
			viewState = 'denied';
			loaded = true;
			return;
		}

		archiveQueue = readArchives(localStorage, pageOwner);
		viewState = 'loading';
		loaded = true;
		// Awaited before a run is picked up, so the loaded list cannot replace its new entries.
		const studioDataLoading = loadStudioData();
		// 默认生图模型 (设置 → 模型 → 生图): the studio opens with it; unset, the remembered one
		const defaultModelLoading = getImageDefaultModelBrief(localStorage.token)
			.then((state) => `${state.model ?? ''}`.trim())
			.catch(() => '');

		const usageResult = await getImageUsageConfig(localStorage.token).catch((error) => error);

		if (
			usageResult instanceof Error ||
			!usageResult ||
			typeof usageResult !== 'object' ||
			!('enabled' in usageResult)
		) {
			loadError = `${usageResult ?? ''}`;
			viewState = 'error';
			return;
		}

		const usageConfig = usageResult as ImageUsageConfig;
		if (!usageConfig.enabled) {
			viewState = 'disabled';
			return;
		}


		await loadWorkspaceModels();
		applyDefaultImageModel(await defaultModelLoading);

		if (loadError) {
			viewState = 'error';
			return;
		}

		viewState = 'ready';

		// Left mid-run (the phone reloaded the page, or it was closed): finish
		// that run instead of losing the image the server is making for it. A run the previous
		// mount still waits for (left for a chat and come back) is joined too, as a second tab
		// would: the server answers both from the same run and files it once (by run id).
		const pendingRun = readPendingImageRun<ImageGenerationRequest, RunRecord>(localStorage, pageOwner);
		if (pendingRun && archiveQueue.some(a => a.runId === pendingRun.id)) {
			clearPendingImageRun(localStorage, pageOwner, pendingRun.id);
		} else if (pendingRun && !loading) {
			await studioDataLoading.catch(() => undefined);
			if (!pageOwner || pageOwner !== get(user)?.id || prepDestroyed) return;
			void runGeneration(pendingRun, true);
		}
		// …and the models of a 对比, each from its own receipt
		const pendingCompare = readPendingCompareRuns<ImageGenerationRequest, RunRecord>(localStorage, pageOwner).filter(
			(run) => {
				if (!archiveQueue.some((a) => a.runId === run.id)) return true;
				clearPendingCompareRun(localStorage, pageOwner, run.id);
				return false;
			}
		);
		if (pendingCompare.length) {
			await studioDataLoading.catch(() => undefined);
			if (!pageOwner || pageOwner !== get(user)?.id || prepDestroyed) return;
			resumeCompareRuns(pendingCompare, true);
		}

		// Drawn but not known to be filed (the phone reloaded the page in between): file it on
		// its own. The server keeps one filing per run; the notice stays only if this fails too.
		if (archiveQueue.length) {
			await studioDataLoading.catch(() => undefined);
			for (const entry of archiveQueue) {
				if (prepDestroyed || pageOwner !== get(user)?.id) return;
				await retryArchive(entry);
			}
		}
	});

	/** One enhancement into the box: a fresh one, or (``revision``) the text in the box revised as
	 * the user asks. 'done' | 'failed' (said in a toast) | 'stopped' (cancelled, or left the page). */
	const runPrep = async (
		revision?: Pick<StudioPrepForm, 'draft' | 'feedback' | 'previous'>
	): Promise<'done' | 'failed' | 'stopped'> => {
		const current = prompt.trim();
		if (prepStarting || preparing || !current) return 'stopped';
		const epoch = ++prepEpoch;
		// a revision keeps the words the user started from (撤回 goes back to them)
		const original = revision && prepared ? prepared.original : current;
		const settings = [
			...(compareMode
				? [
						compareNames ? `- 模型：${compareNames}（同一提示词同时出图对比）` : '',
						compareFrame !== 'auto' ? `- 画幅：${imageFrameLabel(compareFrame, '', $i18n)}` : ''
					]
				: [
						selectedModelMeta?.name || selectedModelRawId ? `- 模型：${selectedModelMeta?.name || selectedModelRawId}` : '',
						usesNativeAspectRatioControls
							? selectedAspectRatioOption !== 'auto'
								? `- 画幅：${nativeAspectRatioLabel(selectedAspectRatioOption)}`
								: ''
							: usingCustomSize
								? activeSize
									? `- 尺寸：${activeSize}`
									: ''
								: frame !== 'auto'
									? `- 画幅：${frameLabel}`
									: ''
					]),
			referenceImages.length ? `- 参考图：${referenceImages.length} 张（在参考图上修改）` : '',
			selectedAssetCards.length
				? `- 复用资产卡：${selectedAssetCards.map((c) => `${c.name}（${c.description.slice(0, 120)}）`).join('；')}`
				: '',
			loadedTemplate ? `- 用了模板：${loadedTemplate.name}` : ''
		]
			.filter(Boolean)
			.join('\n');
		let job: StudioPrepJob;
		prepStarting = true;
		try {
			job = await startStudioPrep(localStorage.token, {
				kind: 'image',
				idea: revision ? original : current,
				settings,
				research: true,
				deeper: false,
				...(revision ?? {})
			});
		} catch (error) {
			toast.error(prepErrorText(error));
			return 'failed';
		} finally {
			prepStarting = false;
		}
		if (epoch !== prepEpoch || prepDestroyed) return 'stopped';
		prepJob = job;
		const ended = await waitForPrep(localStorage.token, job, {
			onUpdate: (latest) => {
				if (epoch === prepEpoch && prepJob?.id === job.id) prepJob = latest;
			},
			stopped: () => prepDestroyed || epoch !== prepEpoch || prepJob?.id !== job.id
		});
		if (prepDestroyed || epoch !== prepEpoch || prepJob?.id !== job.id || ended.status === 'cancelled') return 'stopped';
		if (ended.status === 'done' && ended.result) {
			prepared = { result: ended.result, original, model: ended.model };
			prompt = ended.result.idea;
			prepJob = null;
			return 'done';
		}
		prepJob = ended;
		toast.error(ended.error || '增强没成功');
		return 'failed';
	};

	const enhancePrompt = () => void runPrep();

	/** 「按意见改」: the writer revises the prompt in the box as the user asks. */
	const revisePrompt = async () => {
		const feedback = promptFeedback.trim();
		if (preparing || loading || !prepared || !feedback || !prompt.trim()) return;
		const how = await runPrep({ draft: prompt.trim().slice(0, 6000), feedback, previous: prepared.result });
		if (how === 'done') {
			promptFeedback = '';
			toast.success('已按你的意见改好，看看输入框；满意就点「确认生成」');
		}
	};

	const cancelPrompt = () => {
		if (!prepJob?.id) return;
		prepEpoch++;
		cancelReceipt.begin(prepJob.id, prompt);
	};

	const undoPrompt = () => {
		if (!prepared) return;
		prompt = prepared.original;
		prepared = null;
		promptTextarea?.focus();
	};

	onDestroy(() => {
		prepDestroyed = true;
		if (imageModelSearchTimer) {
			clearTimeout(imageModelSearchTimer);
		}
		if (gallerySearchTimer) clearTimeout(gallerySearchTimer);
		stopElapsedTimer();
		if (compareTimer) clearInterval(compareTimer);
		clearModeDraft('studio');
	});
</script>

<svelte:head>
	<title>{$i18n.t('Images')} | {$WEBUI_NAME}</title>
</svelte:head>

{#if loaded && pageOwner === ($user?.id || '')}
	{#if studioOrigin}
		<div class="mb-2 flex" data-studio-origin>
			<HandoffBack origin={studioOrigin} className="-ml-2.5" />
		</div>
	{/if}
	<div class="is-page" data-teams-ui data-image-page>
	<!-- 分区 + 读数: the same head row as the 视频工作台 (the model moved into 01 参数) -->
	<div class="mb-3 flex flex-wrap items-center justify-between gap-3">
		<div class="halo-seg tm-fade-x flex w-fit max-w-full items-center overflow-x-auto scrollbar-hidden" role="tablist" aria-label="生图工作台分区">
			<button
				type="button"
				role="tab"
				aria-selected={activeTab === 'workbench'}
				class="tab-button {activeTab === 'workbench' ? 'active' : ''}"
				on:click={() => (activeTab = 'workbench')}
			>
				<PhotoSolid className="size-4" />
				<span>{$i18n.t('Workbench')}</span>
			</button>
			<button
				type="button"
				role="tab"
				aria-selected={activeTab === 'prompts'}
				class="tab-button {activeTab === 'prompts' ? 'active' : ''}"
				on:click={() => (activeTab = 'prompts')}
			>
				<Sparkles className="size-4" />
				<span>{$i18n.t('Prompt Management')}</span>
			</button>
			<button
				type="button"
				role="tab"
				aria-selected={activeTab === 'inspiration'}
				class="tab-button {activeTab === 'inspiration' ? 'active' : ''}"
				data-image-tab-inspiration
				on:click={() => (activeTab = 'inspiration')}
			>
				<LightBulb className="size-4" />
				<span>{trText('灵感库', 'Inspiration')}</span>
			</button>
			<button
				type="button"
				role="tab"
				aria-selected={activeTab === 'assets'}
				class="tab-button {activeTab === 'assets' ? 'active' : ''}"
				data-image-tab-assets
				on:click={() => (activeTab = 'assets')}
			>
				<PhotoSolid className="size-4" />
				<span>{trText('资产卡', 'Assets')}{assetCards.length ? ` (${assetCards.length})` : ''}</span>
			</button>
			<button
				type="button"
				role="tab"
				aria-selected={activeTab === 'gallery'}
				class="tab-button {activeTab === 'gallery' ? 'active' : ''}"
				on:click={() => (activeTab = 'gallery')}
			>
				<PhotoSolid className="size-4" />
				<span>{$i18n.t('Gallery')}</span>
			</button>
			<button
				type="button"
				role="tab"
				aria-selected={activeTab === 'history'}
				class="tab-button {activeTab === 'history' ? 'active' : ''}"
				on:click={() => (activeTab = 'history')}
			>
				<Clipboard className="size-4" />
				<span>{$i18n.t('History')}</span>
			</button>
		</div>
		{#if activeTab === 'workbench' && (loading || galleryImages.length)}
			<div class="dk-readouts" data-image-studio-readouts>
				<span class="dk-readout" data-tone={loading ? 'run' : undefined}>出图中 <b>{loading ? '01' : '00'}</b></span>
				<span class="dk-readout">图库 <b>{String(galleryImages.length).padStart(2, '0')}{galleryNext ? '+' : ''}</b></span>
			</div>
		{/if}
	</div>

	{#each archiveQueue.filter(a => a.ownerId === $user?.id) as entry (entry.runId)}
		<section
			role="status"
			class="mb-2 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-amber-500/20 bg-amber-500/[0.07] px-4 py-3 text-sm text-amber-900 dark:text-amber-100"
			data-image-archive-pending
		>
			<span class="min-w-0 flex-1 basis-56">
				{trText('图已经画好，还没确认存进图库', 'The image is ready, but not confirmed in the gallery yet')} · {shortId(entry.runId)}
			</span>
			<button
				type="button"
				class="tm-btn-ghost !text-xs"
				disabled={archiving.has(entry.runId)}
				data-image-archive-retry
				on:click={() => retryArchive(entry)}
			>
				{archiving.has(entry.runId)
					? trText('正在存入图库…', 'Saving…')
					: trText('存入图库（不重新出图）', 'Save to gallery (no redraw)')}
			</button>
		</section>
	{/each}

	{#if viewState !== 'ready' || workspaceNoModels}
		<div class="space-y-4">
			<div class="workspace-toolbar-row">
				<div class="workspace-toolbar-summary">
					<div class="workspace-count-pill">
						<PhotoSolid className="size-3.5" />
						{$i18n.t('Image Studio')}
					</div>
					<div class="text-xs text-gray-500 dark:text-gray-400">
						{blockedReason ?? $i18n.t('Loading image generation settings...')}
					</div>
				</div>
			</div>

			<section class="min-w-0">
				<div class="workspace-empty-state">
					<div class="flex size-14 mx-auto items-center justify-center rounded-2xl bg-gray-100 text-gray-400 dark:bg-gray-800 dark:text-gray-500">
						<PhotoSolid className="size-7" />
					</div>
					<h2 class="mt-4 text-base font-semibold text-gray-900 dark:text-white">
						{viewState === 'denied'
							? $i18n.t('Image generation access required')
							: viewState === 'disabled'
								? $i18n.t('Image generation is disabled')
								: viewState === 'error'
									? $i18n.t('Unable to load image generation')
									: workspaceNoModels
										? $i18n.t('No models available')
										: $i18n.t('Loading...')}
					</h2>
					<p class="mt-2 text-sm text-gray-500 dark:text-gray-400">
						{blockedReason ??
							(viewState === 'loading'
								? $i18n.t('Loading image generation settings...')
								: $i18n.t('Please try again later.'))}
					</p>
					<div class="mt-5 flex flex-wrap justify-center gap-2">
						<button type="button" class="workspace-secondary-button text-xs" on:click={() => location.reload()}>
							{$i18n.t('Refresh')}
						</button>
					</div>
				</div>
			</section>
		</div>
	{:else}
		{#if activeTab === 'workbench'}
			<!-- Desktop: write and set on the left, the result stays in view on the right. Phone: one
			     column with the result right under the composer (the left column's wrapper is
			     display:contents there, so `order` interleaves its parts with the result). -->
			<form
				class="flex flex-col gap-3 fold:grid fold:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] fold:items-start"
				on:submit|preventDefault={submitHandler}
				data-image-studio-workbench
			>
			<section class="contents fold:flex fold:flex-col fold:gap-3">
				<!-- 输入舱: templates, the words, the reference images and the one action of the page -->
				<!-- svelte-ignore a11y-no-static-element-interactions -->
				<div
					class="vs-composer relative order-1 flex flex-col"
					data-scifi-conduit
					data-image-studio-composer
					on:dragover={(event) => {
						if (event.dataTransfer?.types?.includes('Files')) event.preventDefault();
					}}
					on:drop={handleReferenceDrop}
				>
					<!-- the user writes from their own templates: their first few one tap away, the picker beside -->
					<div class="flex items-center gap-2 px-4 pt-3">
						<span class="dk-code shrink-0">模板</span>
						<div class="tm-fade-x flex min-w-0 flex-1 gap-1.5 overflow-x-auto scrollbar-hidden" data-image-studio-quick-templates>
							{#each quickTemplates as template (template.id)}
								<button
									type="button"
									class="sc-opt max-w-[12rem] shrink-0 {template.id === loadedTemplateId ? 'is-on' : ''}"
									title={template.name}
									aria-pressed={template.id === loadedTemplateId}
									data-image-studio-template={template.id}
									on:click={() => loadTemplate(template)}
								>
									<span class="truncate">{shortTemplateName(template.name)}</span>
								</button>
							{/each}
						</div>
						<PromptPicker
							imageMode
							showManage={false}
							on:select={(event) => loadTemplateById(event.detail.id ?? '')}
						/>
					</div>

					<label for="image-studio-prompt" class="sr-only">{$i18n.t('Main Prompt')}</label>
					<textarea
						id="image-studio-prompt"
						bind:this={promptTextarea}
						rows="5"
						bind:value={prompt}
						readonly={preparing}
						on:keydown={handleComposerKeydown}
						on:paste={handlePromptPaste}
						placeholder={savedTemplates.length > 0
							? $i18n.t('Pick a template above, then write what to draw…')
							: $i18n.t('Describe the image you want to generate...')}
						class="tm-scroll min-h-[7.5rem] max-h-[60vh] w-full resize-y bg-transparent px-5 pt-3 pb-2 text-base leading-relaxed text-gray-900 outline-none placeholder:text-gray-400 sm:text-[15px] dark:text-gray-100 dark:placeholder:text-gray-500"
					/>

					<div class="px-4 empty:hidden">
						{#if $cancelReceipt}
							<StudioCancelNotice receipt={cancelReceipt} />
						{:else}
							<StudioPrepPanel
								job={prepJob}
								result={prepared?.result ?? null}
								model={prepared?.model ?? ''}
								onCancel={cancelPrompt}
								onUndo={undoPrompt}
							/>
						{/if}
						{#if palette.length && !preparing}
							<ul class="flex flex-wrap gap-x-3 gap-y-1.5 px-1 pt-2" aria-label="色卡" data-image-prompt-palette>
								{#each palette as color (color.hex)}
									<li class="flex min-w-0 items-center gap-1.5 text-xs text-gray-600 dark:text-gray-300">
										<span
											class="size-4 shrink-0 rounded ring-1 ring-black/10 dark:ring-white/20"
											style="background-color: {color.hex}"
										/>
										{#if color.role}<span class="truncate">{color.role}</span>{/if}
										<span class="font-mono text-2xs text-gray-500 dark:text-gray-500">{color.hex}</span>
									</li>
								{/each}
							</ul>
						{/if}
					</div>

					{#if confirmFirst && prepared && !preparing}
						<div class="vs-sub space-y-2" data-image-prompt-review>
							<span class="dk-code" style="color: hsl(var(--tm-violet))">提示词由你确认</span>
							<p class="text-xs leading-5 text-gray-500 dark:text-gray-400">
								上面就是要发给生图模型的提示词。可以直接改字；想让 {prepWriter} 改哪里，写在下面。满意就点「确认生成」。
							</p>
							<div class="flex flex-col gap-2 sm:flex-row sm:items-end">
								<textarea
									bind:value={promptFeedback}
									rows="2"
									maxlength={PROMPT_FEEDBACK_MAX}
									placeholder="例如：背景换成雨夜街道；人物再小一点留出天空；去掉文字"
									class="vs-well max-h-[40vh] w-full flex-1 resize-y p-2.5 text-base leading-6 sm:text-sm"
									data-image-prompt-feedback
								/>
								<button
									type="button"
									class="sc-opt shrink-0 justify-center !py-1.5"
									disabled={!promptFeedback.trim() || loading}
									on:click={revisePrompt}
									data-image-prompt-revise
								>
									<Sparkles className="size-3.5" strokeWidth="2" />
									<span>按意见改</span>
								</button>
							</div>
						</div>
					{/if}

					{#if referenceImages.length}
						<div class="flex flex-wrap items-center gap-2 px-4 pb-2" data-image-studio-references>
							{#each referenceImages as ref, index (ref.preview ?? ref.url)}
								<div class="relative shrink-0">
									<img
										src={ref.preview ?? ref.url}
										alt={$i18n.t('Reference image')}
										class="size-14 rounded-xl object-cover ring-1 ring-gray-200/70 dark:ring-white/10"
									/>
									{#if ref.uploading}
										<UploadProgress
											progress={ref.progress}
											className="absolute inset-0 rounded-xl bg-black/50 text-white pointer-events-none"
										/>
									{:else if ref.url}
										<button
											type="button"
											class="absolute bottom-0.5 left-0.5 rounded bg-black/70 px-1 py-0.5 text-[10px] leading-none text-white transition hover:bg-black"
											title="涂鸦标注（红框批注改图）"
											data-image-ref-annotate={index}
											on:click={() => openAnnotate(ref.url, `参考图 ${index + 1}`, index)}
										>
											标注
										</button>
									{/if}
									<button
										type="button"
										class="absolute -right-1.5 -top-1.5 rounded-full bg-gray-900 p-0.5 text-white shadow ring-2 ring-white transition hover:bg-gray-700 dark:bg-gray-100 dark:text-gray-900 dark:ring-gray-900"
										aria-label={$i18n.t('Remove reference image')}
										title={$i18n.t('Remove reference image')}
										on:click={() => removeReference(index)}
									>
										<XMark className="size-3" strokeWidth="2.5" />
									</button>
								</div>
							{/each}
							<span class="text-2xs text-gray-500 tabular-nums dark:text-gray-400">
								{referenceUploadPercent !== null
									? referenceUploadPercent < 100
										? $i18n.t('Uploading reference images {{percent}}%', {
												percent: referenceUploadPercent
											})
										: $i18n.t('Processing...')
									: $i18n.t('Generates from these images (edit)')}
							</span>
						</div>
					{/if}

					{#if selectedAssetCards.length}
						<div class="flex flex-wrap items-center gap-1.5 px-4 pb-2" data-image-studio-selected-assets>
							{#each selectedAssetCards as card (card.id)}
								<span class="inline-flex items-center gap-1.5 rounded-full border border-sky-500/35 bg-sky-500/10 px-2.5 py-0.5 text-xs text-sky-800 dark:text-sky-200">
									<span>[{categoryLabel(card.category)}] {card.name}</span>
									<button
										type="button"
										class="rounded-full p-0.5 hover:bg-sky-500/20"
										aria-label="移除资产卡 {card.name}"
										on:click={() => detachAssetCard(card.id)}
									>
										<XMark className="size-3" />
									</button>
								</span>
							{/each}
						</div>
					{/if}

					<!-- 存为模板: kept folded, the templates are picked above -->
					{#if showSaveTemplate}
						<div class="vs-sub space-y-2" data-image-studio-save>
							<span class="dk-code">{loadedTemplate ? trText('更新或另存模板', 'Update or save as new') : $i18n.t('Save as Template')}</span>
							<div class="grid gap-2 sm:grid-cols-2">
								<input
									bind:value={templateName}
									placeholder={$i18n.t('Template name')}
									class="vs-well w-full px-3 py-2 text-base sm:text-sm"
								/>
								<input
									bind:value={templateTags}
									placeholder={$i18n.t('Tags (comma separated)')}
									class="vs-well w-full px-3 py-2 text-base sm:text-sm"
								/>
							</div>
							<div class="flex flex-wrap justify-end gap-2">
								{#if loadedTemplate}
									<button
										type="button"
										class="sc-opt"
										on:click={() => saveTemplate('update')}
										disabled={!templateName.trim()}
										data-halo-template-update
									>
										<Pencil className="size-3.5" />
										<span>{$i18n.t('Update template')}</span>
									</button>
								{/if}
								<button
									type="button"
									class="sc-opt"
									on:click={() => saveTemplate('new')}
									disabled={!templateName.trim()}
									data-halo-template-save-new
								>
									{loadedTemplate ? $i18n.t('Save as new template') : $i18n.t('Save Template')}
								</button>
							</div>
						</div>
					{/if}

					<div class="vs-bar">
						<input
							bind:this={referenceInput}
							type="file"
							accept="image/*"
							multiple
							hidden
							on:change={(event) => {
								const input = event.currentTarget;
								void addReferenceFiles(input.files);
								input.value = '';
							}}
						/>
						{#if referenceImages.length < MAX_REFERENCE_IMAGES}
							<button
								type="button"
								class="sc-opt"
								title={$i18n.t('Optional · paste or drop a photo here')}
								on:click={() => referenceInput?.click()}
								data-image-studio-add-reference
							>
								<PhotoSolid className="size-3.5" />{trText('参考图', 'Reference')}{referenceImages.length ? ` ${referenceImages.length}` : ''}
							</button>
						{/if}
						<button
							type="button"
							class="sc-opt {selectedAssetCards.length ? 'is-on' : ''}"
							title="带入可复用的角色、画风或场景资产卡（自动附参考图与设定；画风卡默认只带文字）"
							on:click={() => (assetPickerOpen = true)}
							data-image-studio-pick-assets
						>
							<span>{trText('资产卡', 'Assets')}{selectedAssetCards.length ? ` ${selectedAssetCards.length}` : ''}</span>
						</button>
						{#if prompt.trim()}
							<button
								type="button"
								class="sc-opt"
								disabled={preparing}
								title="用 {prepWriter} 把提示词写完整（构图、光线、风格、细节）；画真实的东西时先联网查准，改写后放回这里。谁来写在 设置 → 界面 → 对话 里改"
								data-image-studio-enhance
								on:click={enhancePrompt}
							>
								<Sparkles className="size-3.5" strokeWidth="2" />
								<span>{prepared ? '再增强' : '增强'}</span>
							</button>
							<button
								type="button"
								class="sc-opt"
								disabled={preparing}
								data-image-studio-clear-prompt
								on:click={() => {
									prompt = '';
									loadedTemplateId = null;
									promptTextarea?.focus();
								}}
							>
								{$i18n.t('Clear')}
							</button>
						{/if}
						{#if prompt.trim() || loadedTemplate}
							<button
								type="button"
								class="sc-opt max-w-[12rem] {showSaveTemplate ? 'is-on' : ''}"
								aria-expanded={showSaveTemplate}
								title={loadedTemplate ? $i18n.t('Loaded template: {{name}}', { name: loadedTemplate.name }) : ''}
								data-image-studio-save-toggle
								data-halo-loaded-template={loadedTemplate?.id}
								on:click={() => (showSaveTemplate = !showSaveTemplate)}
							>
								<span class="truncate">{loadedTemplate ? trText('改模板', 'Template') : trText('存为模板', 'Save template')}</span>
							</button>
						{/if}
						<div class="ml-auto flex shrink-0 items-center gap-2">
							<SubmitShortcutHint title="快捷键生成" />
							<button
								type="submit"
								class="tm-btn-primary max-sm:!px-3"
								disabled={!canSubmit}
								title={blockedReason ?? ''}
								data-halo-image-generate
							>
								{#if loading || compareBusy}
									<svg class="size-3.5 animate-spin" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" aria-hidden="true">
										<circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4" />
										<path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
									</svg>
								{/if}
								<span data-image-studio-elapsed={loading ? elapsedSeconds : undefined}
									>{loading
										? elapsedSeconds > 0
											? $i18n.t('Generating... {{seconds}}s', { seconds: elapsedSeconds })
											: $i18n.t('Generating...')
										: compareBusy
											? trText('对比出图中…', 'Comparing…')
										: promptPending
											? trText('先增强', 'Enhance first')
											: confirmFirst
												? trText('确认生成', 'Confirm & generate')
												: $i18n.t('Generate')}</span
								>
								{#if !loading && !compareBusy}
									<svg class="size-3.5" viewBox="0 0 16 16" fill="none" aria-hidden="true"
										><path d="M3 8h9.5M8.5 4l4 4-4 4" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" /></svg
									>
								{/if}
							</button>
						</div>
					</div>

					<!-- read-outs: what this picture will be drawn with, and what happens next -->
					<div class="vs-foot">
						<div class="flex flex-wrap items-center gap-1.5">
							<span
								class="dk-chip"
								class:vs-num={!compareMode && (usesNativeAspectRatioControls || usingCustomSize)}
								data-image-studio-frame-summary
							>
								{compareMode
									? imageFrameLabel(compareFrame, '', $i18n)
									: usesNativeAspectRatioControls
										? nativeRatioLabel
										: frameLabel}
							</span>
							{#if compareMode}
								<span class="dk-chip" data-tone="hue" data-image-compare-summary
									>对比 {compareChosen.length} 个模型 · 各 1 张</span
								>
							{:else}
								<span class="dk-chip">{numberOfImages} 张</span>
							{/if}
							{#if !compareMode && offersGif && outputFormat === 'gif'}
								<span class="dk-chip" data-tone="hue">GIF</span>
							{/if}
							{#if (compareMode ? compareOffersTransparent : offersTransparent) && background === 'transparent'}
								<span class="dk-chip" data-tone="hue">{trText('透明底', 'Transparent')}</span>
							{/if}
							{#if referenceImages.length > 0}
								<span class="dk-chip" data-tone="hue">{referenceImages.length} 张参考图</span>
							{/if}
							{#each extras as extra}
								<span class="dk-chip">{extra}</span>
							{/each}
							<span class="dk-chip">{compareMode ? compareNames || '未选模型' : selectedModelLabel || $i18n.t('Model not selected')}</span>
							{#if promptFlow}
								<button
									type="button"
									class="dk-chip hover:underline disabled:cursor-not-allowed disabled:opacity-60"
									title={preparing ? '正在增强，完成后再改' : '改谁来增强、生成前要不要先确认'}
									aria-haspopup="dialog"
									disabled={preparing}
									data-image-prompt-flow
									on:click={openFlowSetting}>{imageFlowSummary(promptFlow)}</button
								>
							{/if}
						</div>
						<p
							class="mt-1.5 text-2xs leading-relaxed {blockedReason ? 'text-amber-700 dark:text-amber-300' : 'text-gray-500 dark:text-gray-400'}"
							data-image-studio-status
						>
							{blockedReason || nextLine}
							{#if flowLoadFailed}
								<button
									type="button"
									class="ml-1 font-medium underline underline-offset-2"
									data-image-reload-flow
									on:click={() => void loadPromptFlow()}>{trText('重新读取', 'Reload')}</button
								>
							{/if}
						</p>
					</div>
				</div>

				<!-- 参数舱: what only the user knows; quality, steps and the rest are the model's -->
				<DeckPanel kind="image" code="01" title="参数" class="order-3" data-image-studio-params>
					<span slot="meta" class="text-2xs text-gray-500 dark:text-gray-400 max-sm:hidden">只问你知道的，其余交给模型</span>
					<div class="dk-panel-body">
						<div class="vp">
							<div class="vp-row">
								<span class="vp-label">模型</span>
								<div class="vp-opts">
									{#if compareMode}
										<!-- 对比: several models, each draws one -->
										<span class="contents" role="group" aria-label="对比的模型" data-image-compare-models>
											{#each modelOptions as option (option.value)}
												{@const picked = compareChosen.includes(option.value)}
												<button
													type="button"
													class="sc-opt {picked ? 'is-on' : ''}"
													aria-pressed={picked}
													disabled={!picked && compareChosen.length >= COMPARE_MAX_MODELS}
													title={option.badge ? `${option.label} · ${option.badge}` : option.label}
													data-image-compare-model={option.value}
													on:click={() => pickCompareModel(option.value)}
												>
													<span class="max-w-[10rem] truncate">{option.label}</span>
													{#if option.badge}<span class="text-2xs opacity-70">{option.badge}</span>{/if}
												</button>
											{/each}
										</span>
									{:else}
										<HaloSelect
											bind:value={selectedModel}
											triggerId={WORKSPACE_IMAGE_MODEL_SELECTOR_ID}
											options={modelOptions}
											placeholder={$i18n.t('Select a model')}
											searchEnabled={true}
											searchPlaceholder={$i18n.t('Search a model')}
											noResultsText={$i18n.t('No results found')}
											className="w-full sm:w-72 text-xs"
											on:search={handleModelSearch}
											on:change={handleModelChange}
										/>
									{/if}
									{#if canCompare}
										<span class="vp-sep" aria-hidden="true" />
										<button
											type="button"
											class="sc-opt {compareMode ? 'is-on' : ''}"
											aria-pressed={compareMode}
											title={trText('一次选 2–3 个模型同时出图，并排对比', 'Draw with 2–3 models at once, side by side')}
											data-image-compare-toggle
											on:click={() => setCompareMode(!compareMode)}>对比</button
										>
									{/if}
								</div>
							</div>
							{#if compareMode}
								<p class="vp-note" data-image-compare-hint>
									选 {COMPARE_MIN_MODELS}–{COMPARE_MAX_MODELS} 个模型（已选 {compareChosen.length} 个），每个出 1 张，同时发出，并排看。
									<button type="button" class="ml-1 underline underline-offset-2 hover:text-gray-900 dark:hover:text-white" on:click={() => (showCompares = true)} data-image-compares-open>最近的对比</button>
								</p>
							{/if}
							{#if $playOn && modelOptions.length > 1}
								{#await import('$lib/components/orbit/TasteHint.svelte') then { default: TasteHint }}
									<TasteHint names={new Map(modelOptions.map((option) => [option.value, option.label]))} />
								{:catch}<!-- an old page after an update -->{/await}
							{/if}
							{#if !compareMode && usesOffiagyImage}
								<p class="vp-note" data-image-studio-offiagy-note>
									{trText(
										'offiagy：Google 账号出图，约半分钟一张，占 offiagy 的额度，不出动图；下次打开仍默认 gpt-image。',
										'offiagy: drawn with the Google account, about 30 s each, uses offiagy quota, no GIFs; next visit starts on gpt-image again.'
									)}
								</p>
							{/if}

							<!-- 画幅: the same frames as the chat's image panel; 自动 asks for none -->
							<div class="vp-row" data-image-studio-frame>
								<span class="vp-label">画幅</span>
								<div class="vp-opts" role="radiogroup" aria-label={trText('画幅', 'Frame')}>
									{#if compareMode}
										<!-- 对比: the named frames; each model takes it its own way (compareNotes) -->
										{#each IMAGE_FRAME_PRESETS as option (option.id)}
											<button
												type="button"
												role="radio"
												aria-checked={compareFrame === option.id}
												class="sc-opt {compareFrame === option.id ? 'is-on' : ''}"
												data-image-compare-frame={option.id}
												on:click={() => (compareFrame = option.id)}
											>
												<span>{trText(option.labelZh, option.labelEn)}</span>
												{#if option.ratio}
													<span class="vp-num text-2xs opacity-75">{option.ratio}</span>
												{/if}
											</button>
										{/each}
									{:else if usesNativeAspectRatioControls}
										{#each nativeAspectRatioOptions as option (option.value)}
											<button
												type="button"
												role="radio"
												aria-checked={selectedAspectRatioOption === option.value}
												class="sc-opt {selectedAspectRatioOption === option.value ? 'is-on' : ''}"
												data-image-native-ratio={option.value}
												on:click={() => (selectedAspectRatioOption = option.value)}
											>
												{#if option.name}
													<span>{trText(option.name.zh, option.name.en)}</span>
													{#if option.value !== 'auto'}
														<span class="vp-num text-2xs opacity-75">{option.value}</span>
													{/if}
												{:else}
													<span class="vp-num">{option.label}</span>
												{/if}
											</button>
										{/each}
									{:else}
										<!-- a ratio without a standard size (故事版 / 宽屏) is only said in an OpenAI route's prompt -->
										{#each IMAGE_FRAME_PRESETS as option (option.id)}
											{@const usable = !option.ratio || Boolean(option.size) || usesPromptShapeRoute}
											<button
												type="button"
												role="radio"
												aria-checked={frame === option.id}
												class="sc-opt {frame === option.id ? 'is-on' : ''}"
												disabled={!usable}
												title={usable ? null : trText('当前模型不支持这个比例。', 'The current model does not support this ratio.')}
												data-image-frame={option.id}
												on:click={() => pickFrame(option.id)}
											>
												<span>{trText(option.labelZh, option.labelEn)}</span>
												{#if option.ratio}
													<span class="vp-num text-2xs opacity-75">{option.ratio}</span>
												{/if}
											</button>
										{/each}
										{#if usingCustomSize}
											<!-- a pixel size only comes from a template or a past run; the page offers none -->
											<button
												type="button"
												role="radio"
												aria-checked="true"
												class="sc-opt is-on"
												title={trText('来自模板或历史记录；点其他画幅换掉', 'From a template or a past run; pick another frame to replace it')}
												data-image-frame={IMAGE_FRAME_CUSTOM}
											>
												<span class="vp-num">{customSizeInput}</span>
											</button>
										{/if}
									{/if}
								</div>
							</div>
							{#if compareMode}
								{#if compareNotes.length}
									<p class="vp-note" data-image-compare-frame-note>
										{compareNotes.map((item) => `${item.label}：${item.note}`).join('；')}
									</p>
								{/if}
							{:else if !usesNativeAspectRatioControls && usesPromptShapeRoute && (frame === 'auto' || frameRatio)}
								<p class="vp-note" data-image-studio-frame-note>
									{frame === 'auto'
										? trText(
												'画幅由模型按描述决定，结果显示真实像素。',
												'The model picks the frame from your description; results show the real pixels.'
											)
										: $i18n.t(
												'The {{ratio}} shape is also written into the prompt. Some routes keep only the shape and draw their own pixel count; results show the real size.',
												{ ratio: frameRatio }
											)}
								</p>
							{/if}
							{#if !compareMode && sizeValidation}
								<div class="vp-note" data-tone="warn" data-image-studio-size-warning>
									<div class="font-semibold">{sizeValidation.title}</div>
									<div>{sizeValidation.description}</div>
									{#if currentConstraint?.requestId}
										<div class="opacity-80">{$i18n.t('Request ID')}: {currentConstraint.requestId}</div>
									{/if}
									{#if recommendedSizes.length > 0}
										<div class="mt-1.5 flex flex-wrap items-center gap-1.5">
											<span>{$i18n.t('Recommended sizes')}</span>
											{#each recommendedSizes as size}
												<button type="button" class="sc-opt vp-num" on:click={() => applyRecommendedSize(size)}>{size}</button>
											{/each}
										</div>
									{/if}
								</div>
							{/if}

							<!-- 对比: one picture per model, no count to ask -->
							{#if !compareMode}
							<div class="vp-row">
								<span class="vp-label">张数</span>
								<div class="vp-opts" role="radiogroup" aria-label={$i18n.t('Number of Images')}>
									{#each ['1', '2', '3', '4'] as count (count)}
										<button
											type="button"
											role="radio"
											aria-checked={numberOfImages === count}
											class="sc-opt {numberOfImages === count ? 'is-on' : ''}"
											data-image-studio-count={count}
											on:click={() => (numberOfImages = count)}
										>
											{count} 张
										</button>
									{/each}
								</div>
							</div>
							{/if}

							{#if compareMode ? compareOffersTransparent : offersGif || offersTransparent}
								<div class="vp-row">
									<span class="vp-label">输出</span>
									<div class="vp-opts">
										{#if offersGif && !compareMode}
											<span class="contents" role="radiogroup" aria-label={$i18n.t('Image format')}>
												{#each [{ value: 'still', label: trText('静图', 'Still') }, { value: 'gif', label: trText('动图 GIF', 'GIF') }] as opt (opt.value)}
													<button
														type="button"
														role="radio"
														aria-checked={outputFormat === opt.value}
														class="sc-opt {outputFormat === opt.value ? 'is-on' : ''}"
														data-image-studio-format={opt.value}
														on:click={() => (outputFormat = opt.value === 'gif' ? 'gif' : 'still')}
													>
														{opt.label}
													</button>
												{/each}
											</span>
										{/if}
										{#if offersGif && offersTransparent && !compareMode}<span class="vp-sep" aria-hidden="true" />{/if}
										{#if compareMode ? compareOffersTransparent : offersTransparent}
											<button
												type="button"
												class="sc-opt {background === 'transparent' ? 'is-on' : ''}"
												aria-pressed={background === 'transparent'}
												title={compareMode
													? trText('只发给能出透明底的模型', 'Sent only to the models that draw one')
													: trText('贴纸、图标、抠图素材用：背景透明（PNG）', 'For stickers, icons and cut-outs: a transparent background (PNG)')}
												data-image-studio-transparent
												on:click={() => (background = background === 'transparent' ? 'auto' : 'transparent')}
											>
												{trText('透明底', 'Transparent')}
											</button>
										{/if}
									</div>
								</div>
								{#if !compareMode && offersGif && outputFormat === 'gif'}
									<p class="vp-note">{$i18n.t('GIF size and background are set by the model')}</p>
								{/if}
							{/if}

							{#if extras.length}
								<p class="vp-note" data-image-studio-extras>
									{trText('模板或历史带来的设置：', 'Brought by a template or a past run: ')}{extras.join(' · ')}
									<button type="button" class="ml-1 underline underline-offset-2 hover:text-gray-900 dark:hover:text-white" on:click={resetExtras} data-image-studio-extras-reset
										>{trText('恢复自动', 'Back to auto')}</button
									>
								</p>
							{/if}
						</div>
					</div>
				</DeckPanel>
			</section>

			<section
				bind:this={resultsSectionElement}
				class="order-2 min-w-0 fold:sticky fold:top-4"
				data-image-studio-results
				data-image-studio-run={unconfirmed ? 'unknown' : runView ? (chamberLive ? 'rendering' : runView.render === 'failed' ? 'failed' : 'done') : 'idle'}
				data-image-compare-run={compareCells.length ? (compareBusy ? 'rendering' : compareUnknown ? 'unknown' : 'done') : undefined}
			>
				{#if compareCells.length}
					<!-- 对比: one cell per model, side by side -->
					<RunConsole
						kind="image"
						variant="card"
						eyebrow={['对比', `${compareCells.length} 个模型`]}
						title={lastPrompt || '对比'}
						steps={compareSteps}
						tone={compareTone}
						live={compareBusy}
						cast={blindOn ? [] : compareCells.map((cell) => ({ model: cell.run.model, name: cell.label, on: cell.state === 'rendering' }))}
						railLabel="对比的进度"
						class="mb-4"
					>
						<svelte:fragment slot="status">
							<StatusChip
								status={compareBusy ? 'running' : compareTone === 'attention' ? 'failed' : 'done'}
								label={compareBusy
									? `出图中 ${compareCells.filter((cell) => cell.state === 'done').length}/${compareCells.length}`
									: compareUnknown
										? '待确认'
										: compareCells.every((cell) => cell.state === 'failed')
											? '没画成'
											: compareCells.some((cell) => cell.state !== 'done')
												? '部分没出'
												: compareCells.some((cell) => cell.save === 'failed')
													? '没存进图库'
													: '已完成'}
								size="sm"
							/>
						</svelte:fragment>
						<svelte:fragment slot="aside">
							{#if lastPrompt}
								<button type="button" class="tm-btn-ghost shrink-0 !text-xs" on:click={copyPromptHandler}>
									<Clipboard className="size-3.5" />
									<span>{$i18n.t('Copy prompt')}</span>
								</button>
							{/if}
						</svelte:fragment>
						<ImageCompareResults
							cells={compareCells}
							now={compareNow}
							develop={compareFresh}
							{sendingToVideo}
							retryDisabled={!promptFlow}
							onPreview={(index) => {
								const cell = compareCells[index];
								if (cell?.images[0]) showCompareShot(`${cell.run.id}:0`);
							}}
							onReference={(url) => {
								addReferenceUrl(url);
								toast.success($i18n.t('Use as reference'));
							}}
							onChat={(url) => void sendImageToChat(url)}
							onVideo={(url) => void sendImageToVideo(url)}
							onDownload={downloadImage}
							onRetry={retryCompareCell}
							onAdopt={adoptCompareModel}
							onCheck={checkCompareCell}
							onForget={forgetCompareCell}
							order={compareOrder}
							cover={compareCover}
							winner={blindWinner}
							keys={!previewOpen && activeTab === 'workbench'}
							onPick={(index) => finishBlind(compareCells[index]?.run.group?.slot ?? index)}
							onNone={finishBlind}
							onPeek={() => finishBlind('peek')}
						/>
						{#if blindOn && blindEnd !== null && $user?.id}
							{#await import('$lib/components/orbit/BlindPick.svelte') then { default: BlindPick }}
								{#key blindRow}
									<BlindPick
										owner={$user.id}
										row={blindRow}
										end={blindEnd}
										admin={$user.role === 'admin'}
										settled={blindOld}
										shown={compareCells
											.filter((cell) => cell.state === 'done')
											.map((cell) => ({ slot: cell.run.group?.slot ?? -1, value: cell.value, label: cell.label }))}
									/>
								{/key}
							{:catch}<!-- an old page after an update -->{/await}
						{/if}
					</RunConsole>
				{/if}
				{#if !compareCells.length || runView || unconfirmed}
				<!-- 渲染舱: the last run as its console — the same render slots as an image reply in a chat -->
				<RunConsole
					kind="image"
					variant="card"
					code={runView ? shortId(runView.id) : ''}
					eyebrow={runView ? [runView.model, runView.size, `${runView.count} 张`] : []}
					title={lastPrompt || $i18n.t('Recent Result')}
					steps={chamberSteps}
					tone={chamberTone}
					telemetry={chamberTelemetry}
					live={chamberLive}
					cast={runView ? [{ model: runView.model }] : []}
					railLabel="生图的进度"
					sigilState={runView ? null : 'idle'}
				>
					<svelte:fragment slot="status">
						{#if runView}
							<StatusChip
								status={chamberLive ? 'running' : runView.render === 'failed' ? 'failed' : 'done'}
								label={runView.save === 'failed' && runView.render === 'done' ? '已出图，待入库' : runView.render === 'active'
									? '渲染中'
									: runView.render === 'failed'
										? '失败'
										: chamberLive
											? '入图库中'
											: '已完成'}
								size="sm"
							/>
						{/if}
					</svelte:fragment>
					<svelte:fragment slot="aside">
						{#if lastPrompt}
							<button type="button" class="tm-btn-ghost shrink-0 !text-xs" on:click={copyPromptHandler}>
								<Clipboard className="size-3.5" />
								<span>{$i18n.t('Copy prompt')}</span>
							</button>
						{/if}
					</svelte:fragment>

					{#if unconfirmed}
						<section
							role="status"
							class="space-y-2 rounded-xl border border-amber-500/20 bg-amber-500/[0.07] p-3 text-sm text-amber-900 dark:text-amber-100"
							data-image-unconfirmed
						>
							<p class="leading-6">
								{trText(
									'暂时确认不了这张图的结果，它可能还在生成。「查询结果」只读取原来那次，不会再出一张图。',
									'The result is not confirmed yet; it may still be rendering. Checking only reads the original run and never draws another image.'
								)}
							</p>
							<div class="flex flex-wrap items-center gap-1.5">
								<button
									type="button"
									class="tm-btn-ghost !px-2.5 !py-1 !text-xs"
									data-image-check-receipt
									on:click={() => unconfirmed && runGeneration(unconfirmed, true)}
									>{trText('查询结果', 'Check result')}</button
								>
								<button
									type="button"
									class="tm-btn-ghost !px-2.5 !py-1 !text-xs"
									data-image-forget-receipt
									on:click={forgetUnconfirmed}>{trText('不再等它', 'Stop waiting')}</button
								>
								<span class="font-mono text-2xs opacity-70">{shortId(unconfirmed.id)}</span>
							</div>
						</section>
					{:else if runView}
						<RenderBay
							items={chamberItems}
							ratio={runView.ratio}
							waited={runView.render === 'active' ? elapsedSeconds : null}
							develop={freshResults}
							label={$i18n.t('Recent Result')}
						>
							<svelte:fragment slot="cell" let:item let:index>
								<button
									type="button"
									class="block size-full cursor-zoom-in"
									aria-label={$i18n.t('Open preview')}
									on:click={() => openPreview(item.image, index)}
									><img src={item.image.url} alt={`${$i18n.t('Generated image')} ${index + 1}`} loading="lazy" /></button
								>
							</svelte:fragment>
							<svelte:fragment slot="actions" let:item let:index>
								<span class="sc-slot-pill pointer-events-none !bg-black/45 font-mono !text-2xs" data-meta>{item.image.size || runView.size}</span>
								<button
									type="button"
									class="sc-slot-pill"
									data-image-result-reference
									on:click|stopPropagation={() => {
										addReferenceUrl(item.image.url);
										toast.success($i18n.t('Use as reference'));
									}}
									title={$i18n.t('Use as reference')}>作参考图</button
								>
								<button
									type="button"
									class="sc-slot-pill"
									data-icon
									on:click|stopPropagation={() => openPreview(item.image, index)}
									aria-label={$i18n.t('Open preview')}
									title={$i18n.t('Open preview')}><ArrowsPointingOut className="size-4" /></button
								>
								<button
									type="button"
									class="sc-slot-pill"
									data-icon
									data-image-result-chat
									on:click|stopPropagation={() => void sendImageToChat(item.image.url)}
									aria-label={$i18n.t('Send to chat')}
									title={$i18n.t('Send to chat')}><ChatBubble className="size-4" /></button
								>
								<button
									type="button"
									class="sc-slot-pill"
									data-icon
									data-image-result-video={index}
									disabled={sendingToVideo}
									on:click|stopPropagation={() => void sendImageToVideo(item.image.url)}
									aria-label={trText('用这张图做视频', 'Make a video with this image')}
									title={trText('用这张图做视频', 'Make a video with this image')}
								><SidebarModeIcon mode="video" className="size-4" /></button>
								<button
									type="button"
									class="sc-slot-pill"
									data-image-result-split={index}
									on:click|stopPropagation={() => openGridSplit(item.image.url, '', item.image.prompt || lastPrompt)}
									title="宫格切分（四视图/九宫格切开入库或作参考）"
								>切分</button>
								<button
									type="button"
									class="sc-slot-pill"
									data-image-result-annotate={index}
									on:click|stopPropagation={() => openAnnotate(item.image.url, `结果 ${index + 1}`)}
									title="涂鸦标注（画红框批注改图）"
								>标注</button>
								<button
									type="button"
									class="sc-slot-pill"
									data-icon
									data-image-result-download
									on:click|stopPropagation={() => downloadImage(item.image.url, index)}
									aria-label={$i18n.t('Save image')}
									title={$i18n.t('Save image')}><ArrowDownTray className="size-4" /></button
								>
							</svelte:fragment>
							<svelte:fragment slot="retry" let:index>
								{#if index === 0 && lastRun}
									<div class="flex flex-wrap gap-1.5">
										<button
											type="button"
											class="tm-btn-ghost !px-2.5 !py-1 !text-xs"
											disabled={loading || !promptFlow}
											data-image-studio-retry
											on:click={() => void retryRun()}>重试</button
										>
										{#if canRetryOffiagyWithFallback}
											<button
												type="button"
												class="tm-btn-ghost !px-2.5 !py-1 !text-xs"
												disabled={loading || !promptFlow}
												data-image-studio-retry-fallback
												on:click={() => void retryWithFallbackModel()}
												>{trText(
													`改用 ${offiagyFallbackLabel} 重试`,
													`Retry with ${offiagyFallbackLabel}`
												)}</button
											>
										{/if}
										{#if runView?.references}
											<button
												type="button"
												class="tm-btn-ghost !px-2.5 !py-1 !text-xs"
												disabled={loading || !promptFlow}
												data-image-studio-retry-without-references
												on:click={() => void retryRun(true)}>不带参考图重试</button
											>
										{/if}
									</div>
								{/if}
							</svelte:fragment>
						</RenderBay>
						{#if $playOn && galleryImages.length >= 3 && (runView.render === 'active' || showDarkroomMatch)}
							{#if showDarkroomMatch}
								{#await import('$lib/components/orbit/PromptMatch.svelte') then { default: PromptMatch }}
									<PromptMatch
										images={galleryImages}
										owner={$user?.id ?? ''}
										compact={true}
										waiting={runView.render === 'active'}
										onUse={(img) => {
											showDarkroomMatch = false;
											void redrawGalleryImage(img);
										}}
										onClose={() => (showDarkroomMatch = false)}
									/>
								{:catch}<!-- an old page after an update -->{/await}
							{:else if runView.render === 'active'}
								<div class="mt-2.5 flex justify-center">
									<button
										type="button"
										class="tm-btn-ghost !rounded-full !px-3.5 !py-1.5 !text-xs"
										data-halo-darkroom-match-open
										on:click={() => (showDarkroomMatch = true)}
									>
										<img src={artUrl('icon-album')} alt="" class="size-4 object-contain" />等图时玩一局图词连连看
									</button>
								</div>
							{/if}
						{/if}
					{:else}
						<!-- nothing yet: the empty viewfinder, waiting -->
						<div class="workspace-empty-state">
							<div class="flex size-14 mx-auto items-center justify-center rounded-2xl bg-gray-100 text-gray-400 dark:bg-gray-800 dark:text-gray-500">
								<PhotoSolid className="size-7" />
							</div>
							<div class="mt-4 text-base font-semibold text-gray-900 dark:text-gray-100">
								{$i18n.t('Your images will appear here after generation.')}
							</div>
							<div class="mt-2 max-w-sm mx-auto text-sm leading-6 text-gray-500 dark:text-gray-400">
								{$i18n.t('Start with a strong subject, then add lighting, composition, materials, and mood for better results.')}
							</div>
						</div>
					{/if}
				</RunConsole>
				{/if}
			</section>
		</form>
	{:else if activeTab === 'prompts'}
		<!-- 提示词管理标签页 -->
		<div class="space-y-4">
			<div class="workspace-section">
				<div class="mb-4 flex flex-wrap items-center justify-between gap-3">
					<div>
						<div class="text-lg font-semibold text-gray-900 dark:text-gray-100">
							{$i18n.t('Saved Templates')}
						</div>
						<div class="text-xs text-gray-500 dark:text-gray-400">
							{$i18n.t('{{count}} templates', { count: savedTemplates.length })}
						</div>
					</div>
					<div class="flex flex-wrap items-center gap-2">
						<input
							bind:this={templateFileInput}
							type="file"
							accept="application/json,.json"
							class="hidden"
							on:change={importTemplatesFromFile}
						/>
						<button
							type="button"
							class="workspace-secondary-button text-xs"
							on:click={() => templateFileInput?.click()}
						>
							<DocumentArrowUpSolid className="size-3.5" />
							<span>{$i18n.t('Import templates')}</span>
						</button>
						<button
							type="button"
							class="workspace-secondary-button text-xs"
							disabled={savedTemplates.length === 0}
							on:click={exportTemplates}
						>
							<DocumentArrowDown className="size-3.5" />
							<span>{$i18n.t('Export templates')}</span>
						</button>
					</div>
				</div>

				{#if savedTemplates.length > 0}
					<div class="mb-3 flex flex-wrap items-center gap-2">
						<div class="relative min-w-[12rem] flex-1">
							<MagnifyingGlass
								className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-gray-400"
							/>
							<input
								bind:value={templateSearchQuery}
								placeholder={$i18n.t('Search templates')}
								class="glass-input w-full py-2 pl-9 pr-8 text-sm text-gray-800 dark:text-gray-100"
							/>
							{#if templateSearchQuery}
								<button
									type="button"
									class="absolute right-2 top-1/2 -translate-y-1/2 rounded-full p-1 text-gray-400 transition hover:text-gray-600 dark:hover:text-gray-200"
									aria-label={$i18n.t('Clear')}
									on:click={() => (templateSearchQuery = '')}
								>
									<XMark className="size-3.5" />
								</button>
							{/if}
						</div>
						<HaloSelect
							bind:value={templateSortBy}
							options={[
								{ value: 'recent', label: $i18n.t('Newest first') },
								{ value: 'name', label: $i18n.t('Name') }
							]}
							className="w-36 text-xs"
						/>
					</div>

					{#if templateTagOptions.length > 0}
						<div class="mb-4 flex flex-wrap gap-1.5">
							<button
								type="button"
								class="rounded-full border px-2.5 py-1 text-xs transition {templateTagFilter === ''
									? activeTagChipClass
									: idleTagChipClass}"
								on:click={() => (templateTagFilter = '')}
							>
								{$i18n.t('All')} · {savedTemplates.length}
							</button>
							{#each templateTagOptions as option (option.tag)}
								<button
									type="button"
									class="max-w-full truncate rounded-full border px-2.5 py-1 text-xs transition {templateTagFilter ===
									option.tag
										? activeTagChipClass
										: idleTagChipClass}"
									on:click={() =>
										(templateTagFilter = templateTagFilter === option.tag ? '' : option.tag)}
								>
									{option.tag} · {option.count}
								</button>
							{/each}
						</div>
					{/if}

					{#if visibleTemplates.length > 0}
						<div class="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
							{#each visibleTemplates as template (template.id)}
								<div class="glass-item flex h-full min-w-0 flex-col p-4">
									<div class="min-w-0">
										<div
											class="line-clamp-2 break-words text-sm font-semibold leading-snug text-gray-900 dark:text-gray-100"
											title={template.name}
										>
											{template.name}
										</div>
										{#if template.tags.length > 0}
											<div class="mt-1.5 flex flex-wrap gap-1">
												{#each template.tags as tag}
													<button
														type="button"
														class="max-w-full truncate rounded-full bg-gray-100 px-2 py-0.5 text-2xs text-gray-600 transition hover:bg-gray-200 dark:bg-gray-800 dark:text-gray-400 dark:hover:bg-gray-700"
														on:click={() => (templateTagFilter = tag)}
													>
														{tag}
													</button>
												{/each}
											</div>
										{/if}
									</div>

									{#if template.config.prompt}
										<div
											class="mt-3 line-clamp-4 flex-1 whitespace-pre-wrap break-words text-xs leading-relaxed text-gray-600 dark:text-gray-400 {isJsonPromptTemplate(
												template.config.prompt
											)
												? 'font-mono'
												: ''}"
											title={template.config.prompt}
										>
											{template.config.prompt}
										</div>
									{:else}
										<div class="mt-3 flex-1 text-xs italic text-gray-500">
											{$i18n.t('No prompt')}
										</div>
									{/if}

									<div
										class="mt-3 flex items-center gap-2 border-t border-gray-200/60 pt-3 dark:border-gray-700/50"
									>
										<button
											type="button"
											class="workspace-secondary-button min-w-0 flex-1 px-3 py-1.5 text-xs"
											on:click={() => {
												loadTemplate(template);
												activeTab = 'workbench';
											}}
										>
											{$i18n.t('Load')}
										</button>
										<Tooltip content={$i18n.t('Edit')}>
											<button
												type="button"
												class="workspace-secondary-button px-2.5 py-1.5 text-xs"
												aria-label={$i18n.t('Edit')}
												data-halo-template-edit={template.id}
												on:click={() => openTemplateEditor(template)}
											>
												<Pencil className="size-3.5" />
											</button>
										</Tooltip>
										<Tooltip content={$i18n.t('Copy prompt')}>
											<button
												type="button"
												class="workspace-secondary-button px-2.5 py-1.5 text-xs"
												disabled={!template.config.prompt}
												aria-label={$i18n.t('Copy prompt')}
												on:click={() => copyTemplatePrompt(template)}
											>
												<Clipboard className="size-3.5" />
											</button>
										</Tooltip>
										<Tooltip content={$i18n.t('Delete')}>
											<button
												type="button"
												class="workspace-secondary-button px-2.5 py-1.5 text-xs text-red-600 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/40"
												aria-label={$i18n.t('Delete')}
												on:click={() => deleteTemplate(template.id)}
											>
												<svg class="size-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
													<path
														stroke-linecap="round"
														stroke-linejoin="round"
														stroke-width="2"
														d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"
													/>
												</svg>
											</button>
										</Tooltip>
									</div>
								</div>
							{/each}
						</div>
					{:else}
						<div class="workspace-empty-state">
							<div class="text-sm text-gray-500 dark:text-gray-400">
								{$i18n.t('No templates match')}
							</div>
						</div>
					{/if}
				{:else}
					<div class="workspace-empty-state">
						<div
							class="flex size-14 mx-auto items-center justify-center rounded-2xl bg-gray-100 text-gray-400 dark:bg-gray-800 dark:text-gray-500"
						>
							<Sparkles className="size-7" />
						</div>
						<div class="mt-4 text-base font-semibold text-gray-900 dark:text-gray-100">
							{$i18n.t('No templates saved yet')}
						</div>
						<div class="mt-2 text-sm text-gray-500 dark:text-gray-400">
							{$i18n.t('Save your favorite prompts and settings as templates for quick reuse.')}
						</div>
					</div>
				{/if}
			</div>
		</div>
	{:else if activeTab === 'assets'}
		<div class="w-full" data-image-assets-tab>
			<div class="glass-card p-4 sm:p-5">
				<div class="mb-4 flex flex-wrap items-center justify-between gap-2">
					<div>
						<div class="text-sm font-semibold text-gray-900 dark:text-gray-100">角色与风格资产卡</div>
						<div class="text-xs text-gray-500 dark:text-gray-400">
							绑定参考图、音色与固定设定，在生图和视频工作台跨作品一键复用
						</div>
					</div>
					<button
						type="button"
						class="workspace-primary-button text-xs"
						data-image-assets-create
						on:click={() => openNewAssetCard()}
					>
						+ 新建资产卡
					</button>
				</div>

				<div class="mb-4 flex flex-wrap items-center gap-2">
					<div class="workspace-search-pill min-w-[180px] flex-1">
						<MagnifyingGlass className="size-4 text-gray-400" />
						<input
							type="text"
							bind:value={assetSearchQuery}
							placeholder="搜索资产卡名称、设定或音色…"
							class="flex-1 bg-transparent text-sm outline-none"
						/>
					</div>
					<div class="flex flex-wrap gap-1.5">
						<button
							type="button"
							class="sc-opt min-h-8 {assetCategoryFilter === '' ? 'is-on' : ''}"
							on:click={() => (assetCategoryFilter = '')}
						>
							全部
						</button>
						{#each ASSET_CARD_CATEGORIES as item (item.key)}
							<button
								type="button"
								class="sc-opt min-h-8 {assetCategoryFilter === item.key ? 'is-on' : ''}"
								on:click={() => (assetCategoryFilter = item.key)}
							>
								{item.label}
							</button>
						{/each}
					</div>
				</div>

				{#if visibleAssetCards.length > 0}
					<div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" data-image-assets-grid>
						{#each visibleAssetCards as card (card.id)}
							<div class="glass-item flex flex-col gap-2.5 p-3" data-asset-card-item={card.id}>
								<div class="flex items-start gap-3">
									<div class="size-16 shrink-0 overflow-hidden rounded-xl bg-gray-100 dark:bg-gray-900">
										{#if card.images[0]?.url}
											<img
												src={imageThumbUrl(card.images[0].url)}
												alt={card.name}
												class="size-full object-cover"
												loading="lazy"
											/>
										{:else}
											<div class="grid size-full place-items-center text-xs text-gray-400">
												{categoryLabel(card.category)}
											</div>
										{/if}
									</div>
									<div class="min-w-0 flex-1 space-y-1">
										<div class="flex items-center gap-1.5">
											<span class="truncate text-sm font-semibold text-gray-900 dark:text-gray-100">{card.name}</span>
											<span class="shrink-0 rounded-full bg-gray-100 px-2 py-0.5 text-[10px] text-gray-600 dark:bg-gray-800 dark:text-gray-300">
												{categoryLabel(card.category)}
											</span>
										</div>
										<div class="text-2xs text-gray-500 dark:text-gray-400">
											{card.images.length} 张参考图{card.images.length && !attachedCardImages(card).length ? '（只带文字）' : ''}{card.voiceNote ? ` · 音色：${card.voiceNote}` : ''}
										</div>
									</div>
								</div>
								{#if card.description}
									<p class="line-clamp-3 text-xs leading-relaxed text-gray-600 dark:text-gray-300">
										{card.description}
									</p>
								{/if}
								<div class="mt-auto flex flex-wrap items-center gap-1.5 pt-1">
									<button
										type="button"
										class="ig-action"
										data-asset-card-use={card.id}
										on:click={() => {
											const next = selectedAssetCardIds.includes(card.id)
												? selectedAssetCardIds
												: [...selectedAssetCardIds, card.id];
											applySelectedAssetCards(next);
											activeTab = 'workbench';
										}}
									>
										带入工作台
									</button>
									<button
										type="button"
										class="ig-action"
										data-asset-card-edit={card.id}
										on:click={() => openEditAssetCard(card)}
									>
										编辑
									</button>
									<button
										type="button"
										class="ig-action hover:!text-rose-600 dark:hover:!text-rose-400"
										data-asset-card-delete={card.id}
										on:click={() => requestDeleteAssetCard(card)}
									>
										删除
									</button>
								</div>
							</div>
						{/each}
					</div>
				{:else}
					<div class="workspace-empty-state">
						<div class="mt-2 text-base font-semibold text-gray-900 dark:text-gray-100">
							{assetCardsLoaded ? (assetCards.length ? '没有匹配的资产卡' : '还没有资产卡') : '正在读取资产卡…'}
						</div>
						<div class="mt-2 text-sm text-gray-500 dark:text-gray-400">
							把常用的主角三视图、画风样图和音色偏好存成资产卡，生图与做视频时可一键复用；画风卡能从喜欢的图里自动提取画风。
						</div>
					</div>
				{/if}
			</div>
		</div>
	{:else if activeTab === 'gallery'}
		<!-- 图库标签页 -->
		<div class="space-y-4">
			<div class="workspace-section">
				<div class="flex flex-wrap items-center justify-between gap-2 mb-4">
					<div class="text-lg font-semibold text-gray-900 dark:text-gray-100">
						{$i18n.t('Image Gallery')}
					</div>
					<div class="flex flex-wrap items-center gap-2">
						<button
							type="button"
							class="inline-flex min-h-8 items-center gap-1.5 rounded-xl border border-sky-500/25 bg-sky-500/10 px-3 py-1.5 text-xs font-medium text-sky-700 transition hover:bg-sky-500/20 dark:border-sky-400/25 dark:bg-sky-400/10 dark:text-sky-300 dark:hover:bg-sky-400/20"
							data-halo-open-treasure
							on:click={() => launch('treasure', sortedGalleryImages, redrawGalleryImage)}
						>
							<svg class="size-3.5" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
								<path d="M8 1.5l1.7 3.8 3.8 1.7-3.8 1.7L8 12.5 6.3 8.7 2.5 7l3.8-1.7Z" />
							</svg>
							<span>图库寻宝</span>
						</button>
						{#if $playOn && $user?.id}
							<button
								type="button"
								class="inline-flex min-h-8 items-center gap-1.5 rounded-xl border border-violet-500/25 bg-violet-500/10 px-3 py-1.5 text-xs font-medium text-violet-700 transition hover:bg-violet-500/20 dark:border-violet-400/25 dark:bg-violet-400/10 dark:text-violet-300 dark:hover:bg-violet-400/20"
								data-halo-open-alchemy
								on:click={() => launch('alchemy', sortedGalleryImages, redrawGalleryImage)}
							>
								<span>灵感炼金</span>
							</button>
						{/if}
						<HaloSelect
							bind:value={gallerySortBy}
							options={[
								{ value: 'recent', label: $i18n.t('Recent') },
								{ value: 'favorites', label: $i18n.t('Favorites') }
							]}
							className="text-xs w-32"
						/>
					</div>
				</div>

				<div class="workspace-search mb-3">
					<svg class="size-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
						<path
							stroke-linecap="round"
							stroke-linejoin="round"
							stroke-width="2"
							d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"
						/>
					</svg>
					<input
						bind:value={gallerySearchQuery}
						placeholder={$i18n.t('Search images...')}
						class="flex-1 bg-transparent outline-none text-sm"
					/>
				</div>

				{#if $playOn && $user?.id}
					{#await import('$lib/components/orbit/AlbumShelf.svelte') then { default: AlbumShelf }}
						<AlbumShelf
							owner={$user.id}
							bind:picked={galleryAlbum}
							revision={galleryWriteRevision}
							onPreview={(id) => {
								const image = galleryImages.find((item) => item.id === id);
								if (image) openGalleryPreview(image);
							}}
							onDraw={(image) => void redrawGalleryImage(image)}
							onAlchemy={(id, album) => {
								const found =
									galleryImages.find((item) => item.id === id) ??
									sortedGalleryImages.find((item) => item.id === id);
								if (found) openAlchemyForGallery(found);
								else if (album.recent[0]) {
									openAlchemyForGallery({
										id: album.recent[0].id,
										url: album.recent[0].url,
										prompt: album.name,
										model: '',
										size: '',
										createdAt: 0,
										album: album.id
									});
								}
							}}
							onTreasure={() => void launch('treasure', sortedGalleryImages, redrawGalleryImage)}
							onSorted={() => void readGalleryPage(galleryAsked)}
						/>
					{:catch}<!-- an old page after an update -->{/await}
				{/if}

				<!-- 来源: where the picture was made; the server filters, so the pages stay right -->
				<div
					class="mb-4 flex flex-wrap items-center gap-1.5"
					role="radiogroup"
					aria-label={trText('来源', 'Source')}
					data-image-gallery-origins
				>
					{#each GALLERY_ORIGIN_FILTERS as option (option.value)}
						<button
							type="button"
							role="radio"
							aria-checked={galleryOriginFilter === option.value}
							class="sc-opt min-h-8 {galleryOriginFilter === option.value ? 'is-on' : ''}"
							data-image-gallery-origin={option.value || 'all'}
							on:click={() => (galleryOriginFilter = option.value)}
						>
							{trText(option.zh, option.en)}
						</button>
					{/each}
				</div>

				{#if sortedGalleryImages.length > 0 || galleryNext}
					<div class="ig-grid">
						{#each sortedGalleryImages as image (image.id)}
							{@const caption = galleryCaption(image)}
							<div class="glass-item flex min-w-0 flex-col p-1.5">
								<!-- the whole picture in a square, on a plain ground (no blur: cheap on a phone) -->
								<div class="relative aspect-square overflow-hidden rounded-lg bg-gray-100 dark:bg-gray-900">
									<!-- a button: the preview opens from a keyboard and a touch screen too -->
									<button
										type="button"
										class="block size-full cursor-zoom-in"
										aria-label={$i18n.t('Open preview')}
										data-image-gallery-preview={image.id}
										on:click={() => openGalleryPreview(image)}
										><img
											src={imageThumbUrl(image.url)}
											alt={caption}
											class="size-full object-contain"
											loading="lazy"
											decoding="async"
											on:error={(event) => fallbackToOriginal(event, image.url)}
										/></button
									>
									<div class="absolute right-1.5 top-1.5 flex gap-1">
										<button
											type="button"
											class="rounded-lg bg-white/85 p-1.5 text-gray-500 shadow-sm transition hover:bg-white hover:text-red-600 dark:bg-gray-900/85 dark:text-gray-400 dark:hover:bg-gray-900 dark:hover:text-red-400"
											aria-label={$i18n.t('Delete')}
											title={$i18n.t('Delete')}
											data-image-gallery-delete={image.id}
											on:click={() => deleteStudioItem('gallery', image.id)}
										>
											<GarbageBin className="size-4" />
										</button>
										<button
											type="button"
											class="rounded-lg bg-white/85 p-1.5 shadow-sm transition hover:bg-white dark:bg-gray-900/85 dark:hover:bg-gray-900"
											aria-label={$i18n.t('Favorite')}
											aria-pressed={Boolean(image.favorite)}
											disabled={favoritesSaving.has(image.id)}
											on:click={() => toggleFavorite(image.id)}
										>
											<svg
												class="size-4 {image.favorite
													? 'text-yellow-600 dark:text-yellow-500 fill-yellow-500'
													: 'text-gray-400'}"
												fill={image.favorite ? 'currentColor' : 'none'}
												stroke="currentColor"
												viewBox="0 0 24 24"
											>
												<path
													stroke-linecap="round"
													stroke-linejoin="round"
													stroke-width="2"
													d="M11.049 2.927c.3-.921 1.603-.921 1.902 0l1.519 4.674a1 1 0 00.95.69h4.915c.969 0 1.371 1.24.588 1.81l-3.976 2.888a1 1 0 00-.363 1.118l1.518 4.674c.3.922-.755 1.688-1.538 1.118l-3.976-2.888a1 1 0 00-1.176 0l-3.976 2.888c-.783.57-1.838-.197-1.538-1.118l1.518-4.674a1 1 0 00-.363-1.118l-3.976-2.888c-.784-.57-.38-1.81.588-1.81h4.914a1 1 0 00.951-.69l1.519-4.674z"
												/>
											</svg>
										</button>
									</div>
								</div>
								<div class="flex min-w-0 flex-1 flex-col gap-1.5 px-1 pb-0.5 pt-2">
									<div
										class="text-xs leading-snug text-gray-700 line-clamp-2 dark:text-gray-300"
										title={caption}
										data-image-gallery-caption={image.id}
									>
										{caption}
									</div>
									<div class="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-2xs text-gray-500 dark:text-gray-500">
										<span class="shrink-0">{new Date(image.createdAt).toLocaleDateString()}</span>
										{#if image.chatId}
											<a
												href={`/c/${encodeURIComponent(image.chatId)}`}
												class="min-w-0 truncate underline-offset-2 hover:text-gray-800 hover:underline dark:hover:text-gray-200"
												title={$i18n.t('Made in a chat')}
												data-image-gallery-chat
											>
												{$i18n.t('Open the chat')}
											</a>
										{:else if image.teamId}
											<a
												href={`/teams/${encodeURIComponent(image.teamId)}/conclusion`}
												class="min-w-0 truncate underline-offset-2 hover:text-gray-800 hover:underline dark:hover:text-gray-200"
												title={$i18n.t('Picture of a team result')}
												data-image-gallery-team
											>
												{$i18n.t('Open the team')}
											</a>
										{/if}
										{#if $playOn && galleryAlbum}
											<select
												class="ml-auto min-h-8 max-w-[7rem] rounded-md bg-transparent py-0.5 text-2xs text-gray-500 dark:text-gray-400"
												aria-label="换到别的画册"
												value={galleryAlbum}
												on:change={(event) => void moveToAlbum(image, event.currentTarget.value)}
											>
												{#each Object.entries(ALBUM_NAMES) as [id, name]}<option value={id}>{name}</option>{/each}
											</select>
										{/if}
									</div>
									<div class="ig-actions mt-auto">
										<button
											type="button"
											class="ig-action"
											data-image-gallery-redraw={image.id}
											title={trText('把提示词放回工作台再画一张', 'Put the prompt back on the workbench to draw again')}
											on:click={() => void redrawGalleryImage(image)}
										>{trText('再画', 'Redraw')}</button>
										<button
											type="button"
											class="ig-action"
											data-image-gallery-video={image.id}
											disabled={sendingToVideo}
											title={trText('用这张图做视频', 'Make a video with this image')}
											on:click={() => void sendImageToVideo(image.url)}
										>{trText('做视频', 'Video')}</button>
										<button
											type="button"
											class="ig-action"
											data-image-gallery-reference
											title={$i18n.t('Use as reference')}
											on:click={() => {
												addReferenceUrl(image.url);
												activeTab = 'workbench';
											}}
										>{trText('参考图', 'Reference')}</button>
										<button
											type="button"
											class="ig-action"
											data-image-gallery-split={image.id}
											title="宫格切分（四视图/九宫格切开）"
											on:click={() => openGridSplit(image.url, image.title || '', image.prompt || '')}
										>切分</button>
										<button
											type="button"
											class="ig-action"
											data-image-gallery-annotate={image.id}
											title="涂鸦标注（红框批注改图）"
											on:click={() => openAnnotate(image.url, image.title || '')}
										>标注</button>
										<button
											type="button"
											class="ig-action"
											data-image-gallery-asset={image.id}
											title="把这张图存成可复用的角色/风格资产卡"
											on:click={() =>
												openNewAssetCard(
													{ url: image.url, fileId: fileIdFromUrl(image.url), name: image.title || undefined },
													image.prompt || ''
												)}
										>资产卡</button>
									</div>
								</div>
							</div>
						{/each}
					</div>
					<LoadMore
						more={!!galleryNext}
						loading={galleryLoadingMore}
						onMore={loadMoreGallery}
						shown={galleryImages.length}
					/>
				{:else}
					<div class="workspace-empty-state">
						<div
							class="flex size-14 mx-auto items-center justify-center rounded-2xl bg-gray-100 text-gray-400 dark:bg-gray-800 dark:text-gray-500"
						>
							<PhotoSolid className="size-7" />
						</div>
						<div class="mt-4 text-base font-semibold text-gray-900 dark:text-gray-100">
							{$i18n.t('No images in gallery')}
						</div>
						<div class="mt-2 text-sm text-gray-500 dark:text-gray-400">
							{$i18n.t('Generated images will be saved here automatically.')}
						</div>
					</div>
				{/if}
			</div>
		</div>
	{:else if activeTab === 'history'}
		<!-- 历史任务标签页 -->
		<div class="space-y-4">
			<div class="workspace-section">
				<div class="flex items-center justify-between mb-4">
					<div class="text-lg font-semibold text-gray-900 dark:text-gray-100">
						{$i18n.t('Generation History')}
					</div>
					{#if generationHistory.length > 0}
						<button
							type="button"
							class="workspace-secondary-button text-xs"
							data-image-history-clear
							on:click={clearHistory}
						>
							{$i18n.t('Clear History')}
						</button>
					{/if}
				</div>

				{#if generationHistory.length > 0}
					<div class="space-y-2">
						{#each generationHistory as item (item.id)}
							<div class="glass-item p-4">
								<div class="flex items-start gap-3">
									<div class="shrink-0">
										{#if item.status === 'success'}
											<div
												class="size-8 rounded-lg bg-green-100 dark:bg-green-900/30 flex items-center justify-center"
											>
												<svg
													class="size-4 text-green-600 dark:text-green-400"
													fill="currentColor"
													viewBox="0 0 20 20"
												>
													<path
														fill-rule="evenodd"
														d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z"
														clip-rule="evenodd"
													/>
												</svg>
											</div>
										{:else}
											<div
												class="size-8 rounded-lg bg-red-100 dark:bg-red-900/30 flex items-center justify-center"
											>
												<svg
													class="size-4 text-red-600 dark:text-red-400"
													fill="currentColor"
													viewBox="0 0 20 20"
												>
													<path
														fill-rule="evenodd"
														d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z"
														clip-rule="evenodd"
													/>
												</svg>
											</div>
										{/if}
									</div>

									<div class="min-w-0 flex-1">
										<div class="text-sm text-gray-900 dark:text-gray-100 line-clamp-2">
											{item.title || item.prompt}
										</div>
										<div
											class="flex flex-wrap items-center gap-x-2 gap-y-1 mt-1 text-xs text-gray-500 dark:text-gray-400"
										>
											<span>{item.model}</span>
											<span>•</span>
											<span>{new Date(item.createdAt).toLocaleString()}</span>
											{#if historyDuration(item)}
												<span>•</span>
												<span class="tabular-nums">{historyDuration(item)}</span>
											{/if}
											<span class="ml-auto flex items-center gap-0.5">
												<button
													type="button"
													class="rounded-full px-2.5 py-1 font-medium text-gray-700 transition hover:bg-gray-100 dark:text-gray-200 dark:hover:bg-gray-800"
													data-image-history-reuse={item.id}
													disabled={loading || preparing}
													on:click={() => reuseHistoryEntry(item)}
												>
													{$i18n.t('Use again')}
												</button>
												<button
													type="button"
													class="rounded-full p-1.5 text-gray-400 transition hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/40 dark:hover:text-red-400"
													aria-label={$i18n.t('Delete')}
													title={$i18n.t('Delete')}
													data-image-history-delete={item.id}
													on:click={() => deleteStudioItem('history', item.id)}
												>
													<GarbageBin className="size-4" />
												</button>
											</span>
										</div>

										{#if item.status === 'success' && item.images}
											<div class="flex gap-2 mt-2">
												{#each item.images.slice(0, 4) as imageUrl}
													<button
														type="button"
														class="shrink-0 rounded-lg cursor-zoom-in"
														aria-label={$i18n.t('Open preview')}
														on:click={() => {
															previewGalleryId = '';
															previewSrc = imageUrl;
															previewAlt = item.prompt;
															previewOpen = true;
														}}
														><img
															src={imageThumbUrl(imageUrl)}
															alt=""
															class="size-16 rounded-lg object-cover transition hover:opacity-80"
															loading="lazy"
															decoding="async"
															on:error={(event) => fallbackToOriginal(event, imageUrl)}
														/></button
													>
												{/each}
											</div>
										{/if}

										{#if item.status === 'failed' && item.error}
											<div class="mt-2 text-xs text-red-600 dark:text-red-400">
												{item.error}
											</div>
										{/if}
									</div>
								</div>
							</div>
						{/each}
					</div>
					<LoadMore
						more={!!historyNext}
						loading={historyLoadingMore}
						onMore={loadMoreHistory}
						shown={generationHistory.length}
					/>
				{:else}
					<div class="workspace-empty-state">
						<div
							class="flex size-14 mx-auto items-center justify-center rounded-2xl bg-gray-100 text-gray-400 dark:bg-gray-800 dark:text-gray-500"
						>
							<Clipboard className="size-7" />
						</div>
						<div class="mt-4 text-base font-semibold text-gray-900 dark:text-gray-100">
							{$i18n.t('No generation history')}
						</div>
						<div class="mt-2 text-sm text-gray-500 dark:text-gray-400">
							{$i18n.t('Your generation history will appear here.')}
						</div>
					</div>
				{/if}
			</div>
		</div>
	{/if}
	{#if inspirationOpened}
		<div class={activeTab === 'inspiration' ? '' : 'hidden'}>
			<InspirationLibrary
				active={activeTab === 'inspiration'}
				admin={$user?.role === 'admin'}
				onUse={(item) => void useInspiration(item)}
				onSave={saveInspiration}
				tr={trText}
			/>
		</div>
	{/if}
	{/if}
	</div>
{/if}

<ImagePreview
	bind:show={previewOpen}
	src={previewSrc}
	alt={previewAlt}
	actions={previewActions}
	onPrev={previewPrev}
	onNext={previewNext}
	caption={previewCaption}
/>

<ImageGridSplitModal
	bind:show={gridSplitOpen}
	imageUrl={gridSplitUrl}
	imageTitle={gridSplitTitle}
	imagePrompt={gridSplitPrompt}
	maxReferences={Math.max(1, MAX_REFERENCE_IMAGES - referenceImages.length)}
	on:savedGallery={handleGridSavedGallery}
	on:useReferences={handleGridUseReferences}
/>

<ImageAnnotateModal
	bind:show={annotateOpen}
	imageUrl={annotateUrl}
	imageTitle={annotateTitle}
	replaceRefIndex={annotateReplaceIndex}
	on:useReference={handleAnnotateUseReference}
	on:saveGallery={handleAnnotateSaveGallery}
/>

<AssetCardModal
	bind:show={assetCardModalOpen}
	editing={editingAssetCard}
	initialImage={assetCardInitImage}
	initialDescription={assetCardInitDesc}
	on:saved={onAssetCardSaved}
/>

<AssetCardPickerModal
	bind:show={assetPickerOpen}
	cards={assetCards}
	selectedIds={selectedAssetCardIds}
	loading={!assetCardsLoaded}
	on:confirm={(e) => applySelectedAssetCards(e.detail.ids)}
	on:create={() => openNewAssetCard()}
/>

<ConfirmDialog
	bind:show={assetDeleteConfirmOpen}
	title={assetDeleteTarget ? `删除资产卡「${assetDeleteTarget.name}」？` : '删除资产卡？'}
	message="删除后不会删掉原参考图文件，但该资产卡的固定设定与音色偏好将无法恢复。"
	confirmLabel="删除"
	onConfirm={() => {
		if (assetDeleteTarget) void deleteAssetCard(assetDeleteTarget);
	}}
/>

{#if showCompares}
	<RecentCompares bind:show={showCompares} on:open={(event) => openKeptCompare(event.detail)} />
{/if}

<Modal bind:show={showFlowSetting} size="md">
	<div class="flex flex-col gap-3 px-5 pb-5 pt-4 text-gray-800 dark:text-gray-100" data-image-flow-dialog>
		<div class="flex items-center justify-between gap-3">
			<div class="text-lg font-semibold">提示词增强</div>
			<button
				type="button"
				class="rounded-full p-1 text-gray-400 transition hover:text-gray-600 dark:hover:text-gray-200"
				aria-label="关闭"
				data-image-flow-close
				on:click={() => (showFlowSetting = false)}
			>
				<XMark className="size-4" />
			</button>
		</div>
		{#if showFlowSetting}
			<StudioFlowSetting kind="image" on:saved={(event) => useSavedFlow(event.detail)} />
		{/if}
	</div>
</Modal>

<Modal bind:show={showTemplateEditor} size="md">
	{#if editingTemplate}
		<form
			class="flex flex-col gap-3 px-5 pb-5 pt-4 text-gray-800 dark:text-gray-100"
			data-halo-template-editor={editingTemplate.id}
			on:submit|preventDefault={submitTemplateEdit}
		>
			<div class="flex items-center justify-between gap-3">
				<div class="text-lg font-semibold">{$i18n.t('Edit template')}</div>
				<button
					type="button"
					class="rounded-full p-1 text-gray-400 transition hover:text-gray-600 dark:hover:text-gray-200"
					aria-label={$i18n.t('Close')}
					on:click={closeTemplateEditor}
				>
					<XMark className="size-4" />
				</button>
			</div>

			<label class="flex flex-col gap-1 text-xs text-gray-500 dark:text-gray-400">
				<span>{$i18n.t('Template name')}</span>
				<input
					bind:value={editName}
					name="name"
					maxlength="120"
					class="w-full rounded-xl border border-gray-200/80 bg-white px-3 py-2 text-sm text-gray-800 outline-none transition focus:border-gray-300 dark:border-gray-700/60 dark:bg-gray-950/70 dark:text-gray-100 dark:focus:border-gray-600"
				/>
			</label>

			<label class="flex flex-col gap-1 text-xs text-gray-500 dark:text-gray-400">
				<span>{$i18n.t('Tags (comma separated)')}</span>
				<input
					bind:value={editTags}
					name="tags"
					class="w-full rounded-xl border border-gray-200/80 bg-white px-3 py-2 text-sm text-gray-800 outline-none transition focus:border-gray-300 dark:border-gray-700/60 dark:bg-gray-950/70 dark:text-gray-100 dark:focus:border-gray-600"
				/>
			</label>

			<label class="flex flex-col gap-1 text-xs text-gray-500 dark:text-gray-400">
				<span>{$i18n.t('Prompt')}</span>
				<textarea
					bind:value={editPrompt}
					name="prompt"
					rows="10"
					class="w-full resize-y rounded-xl border border-gray-200/80 bg-white px-3 py-2 text-sm leading-relaxed text-gray-800 outline-none transition focus:border-gray-300 dark:border-gray-700/60 dark:bg-gray-950/70 dark:text-gray-100 dark:focus:border-gray-600 {isJsonPromptTemplate(
						editPrompt
					)
						? 'font-mono'
						: ''}"
				/>
			</label>

			<label class="flex flex-col gap-1 text-xs text-gray-500 dark:text-gray-400">
				<span>{$i18n.t('Negative prompt (optional)')}</span>
				<textarea
					bind:value={editNegativePrompt}
					name="negativePrompt"
					rows="2"
					class="w-full resize-y rounded-xl border border-gray-200/80 bg-white px-3 py-2 text-sm text-gray-800 outline-none transition focus:border-gray-300 dark:border-gray-700/60 dark:bg-gray-950/70 dark:text-gray-100 dark:focus:border-gray-600"
				/>
			</label>

			<div class="text-xs text-gray-500 dark:text-gray-400">
				<span class="font-medium">{$i18n.t('Generation settings')}:</span>
				{#if editingTemplateSettings.length > 0}
					{#each editingTemplateSettings as setting (setting.key)}
						<span
							class="ml-1 inline-block rounded-full bg-gray-100 px-2 py-0.5 text-2xs text-gray-600 dark:bg-gray-800 dark:text-gray-300"
							>{setting.key} {setting.value}</span
						>
					{/each}
				{:else}
					<span class="ml-1 italic">{$i18n.t('None')}</span>
				{/if}
				<div class="mt-1">
					{$i18n.t('To change them, load the template into the workbench and use Update template.')}
				</div>
			</div>

			<div class="flex justify-end gap-2 pt-1">
				<button
					type="button"
					class="workspace-secondary-button text-xs"
					on:click={closeTemplateEditor}
				>
					{$i18n.t('Cancel')}
				</button>
				<button
					type="submit"
					class="workspace-primary-button text-xs"
					disabled={templateEditSaving || (!editName.trim() && !editPrompt.trim())}
					data-halo-template-editor-save
				>
					{$i18n.t('Save')}
				</button>
			</div>
		</form>
	{/if}
</Modal>

<style>
	/* the gallery: as many square cells as fit the width (two on a phone, more on a fold or a
	   desktop), whatever the page around it takes */
	.ig-grid {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(min(100%, 10.5rem), 1fr));
		gap: 0.75rem;
	}
	@media (min-width: 900px) {
		.ig-grid {
			grid-template-columns: repeat(auto-fill, minmax(13rem, 1fr));
		}
	}
	/* a card's actions: short words that wrap to a second line before they squeeze */
	.ig-actions {
		display: flex;
		flex-wrap: wrap;
		gap: 0.25rem;
	}
	.ig-action {
		display: inline-flex;
		min-height: 2rem;
		align-items: center;
		justify-content: center;
		border-radius: 9999px;
		padding: 0 0.6rem;
		font-size: 12px;
		font-weight: 500;
		white-space: nowrap;
		color: rgb(55 65 81);
		background: rgb(15 23 42 / 0.05);
		transition: background-color 0.15s ease;
	}
	.ig-action:hover:not(:disabled) {
		background: rgb(15 23 42 / 0.1);
	}
	.ig-action:disabled {
		opacity: 0.5;
	}
	.ig-action:focus-visible {
		outline: 2px solid hsl(var(--sc-hue, 212 96% 50%));
		outline-offset: 2px;
	}
	:global(.dark) .ig-action {
		color: rgb(229 231 235);
		background: rgb(255 255 255 / 0.06);
	}
	:global(.dark) .ig-action:hover:not(:disabled) {
		background: rgb(255 255 255 / 0.12);
	}
</style>
