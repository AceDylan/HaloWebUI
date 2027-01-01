<script lang="ts">
	import { createEventDispatcher, getContext, onMount, onDestroy, tick } from 'svelte';
	import type { Writable } from 'svelte/store';
	import { toast } from 'svelte-sonner';
	import { formatError } from '$lib/utils/format-error';

	import { chatListRefreshRevision, config, models, settings, theme, user } from '$lib/stores';
	import type { UserSettingsContext } from '$lib/types/user-settings';
	import { updateUserInfo } from '$lib/apis/users';
	import { archiveInactiveChats, restoreAutoArchivedChats } from '$lib/apis/chats';
	import { getUserPosition } from '$lib/utils';
	import { getLanguages, changeLanguage, translateWithDefault } from '$lib/i18n';
	import { resolveCopyFormattedPreference } from '$lib/utils/copy-format';
	import { getModelChatDisplayName } from '$lib/utils/model-display';
	import { getModelSelectionId, resolveModelSelectionId } from '$lib/utils/model-identity';
	import {
		setTextScale,
		TEXT_SCALE_DEFAULT,
		TEXT_SCALE_MAX,
		TEXT_SCALE_MIN
	} from '$lib/utils/text-scale';
	import {
		normalizeHtmlVisualMode,
		type HtmlVisualMode
	} from '$lib/utils/html-visual-mode';

	import Switch from '$lib/components/common/Switch.svelte';
	import ConfirmDialog from '$lib/components/common/ConfirmDialog.svelte';
	import Spinner from '$lib/components/common/Spinner.svelte';
	import QuestionMarkCircle from '$lib/components/icons/QuestionMarkCircle.svelte';
	import HaloSelect from '$lib/components/common/HaloSelect.svelte';
	import ThemeSelector from '$lib/components/common/ThemeSelector.svelte';
	import {
		ACCENT_IDS,
		ACCENT_SWATCHES,
		DEFAULT_ACCENT,
		normalizeAccent,
		type AccentId
	} from '$lib/utils/appearance-accent';
	import Textarea from '$lib/components/common/Textarea.svelte';
	import Tooltip from '$lib/components/common/Tooltip.svelte';
	import CodeHighlightThemePreview from '$lib/components/settings/CodeHighlightThemePreview.svelte';
	import MermaidThemePreview from '$lib/components/settings/MermaidThemePreview.svelte';
	import ChatTransitionPreview from '$lib/components/settings/ChatTransitionPreview.svelte';
	import { cloneSettingsSnapshot, isSettingsSnapshotEqual } from '$lib/utils/settings-dirty';
	import { systemPrefersDark } from '$lib/utils/hub-embed';
	import { guardViewTransition } from '$lib/utils/transitions';
	import {
		MODEL_DECK_LIMIT,
		MODEL_DECK_MAX,
		MODEL_DECK_MIN,
		modelDeckSize
	} from '$lib/utils/model-deck';
	import {
		DEFAULT_CHAT_TRANSITION_MODE,
		DEFAULT_HIGHLIGHTER_THEME,
		DEFAULT_MERMAID_THEME,
		LOBE_HIGHLIGHTER_THEMES,
		LOBE_MERMAID_THEMES,
		resolveChatTransitionMode,
		type ChatTransitionMode,
		normalizeHighlighterTheme,
		normalizeMermaidTheme,
		type MermaidThemeId
	} from '$lib/utils/lobehub-chat-appearance';
	const dispatch = createEventDispatcher();
	const i18n: Writable<any> = getContext('i18n');
	const tr = (key: string, defaultValue: string, options: Record<string, any> = {}) =>
		translateWithDefault($i18n, key, defaultValue, options);
	const { getModels } = getContext<UserSettingsContext>('user-settings');

	export let saveSettings: Function;

	type SectionKey = 'appearance' | 'layout' | 'chat' | 'input';

	// The section to render; the page shell picks it from ?tab= and owns the header.
	export let activeSection: SectionKey;

	type ThemePreference = 'light' | 'dark' | 'system';
	type ImageCompressionPreset = 'auto' | 'standard' | 'medium' | 'small' | 'custom';
	type BuiltInImageCompressionPreset = Exclude<ImageCompressionPreset, 'custom'>;
	type ImageCompressionSize = { width: string; height: string };

	let loading = true;
	let modelsLoading = false;
	let modelsLoadError: string | null = null;

	// Appearance
	// Only expose system/dark/light in the UI, but keep legacy theme classes here so we can
	// reliably clean them up for users upgrading from older versions.
	const normalizeTheme = (rawTheme: string | null | undefined): ThemePreference => {
		if (rawTheme === 'system' || rawTheme === 'dark' || rawTheme === 'light') return rawTheme;
		if (rawTheme === 'oled-dark' || rawTheme === 'her' || rawTheme === 'rose-pine dark')
			return 'dark';
		if (rawTheme === 'rose-pine-dawn light') return 'light';
		return 'system';
	};
	let themes = ['dark', 'light', 'her', 'rose-pine dark', 'rose-pine-dawn light', 'oled-dark'];
	let selectedTheme: ThemePreference = 'system';
	let accentColor: AccentId = DEFAULT_ACCENT;
	let highContrastMode = false;
	let highlighterTheme = DEFAULT_HIGHLIGHTER_THEME;
	let languages: Awaited<ReturnType<typeof getLanguages>> = [];
	let lang = '';
	let mermaidTheme: MermaidThemeId = DEFAULT_MERMAID_THEME;

	// UI
	let backgroundImageUrl: string | null = null;
	let inputFiles: FileList | null = null;
	let filesInputElement: HTMLInputElement | null = null;

	let landingPageMode = '';
	let chatBubble = true;
	let widescreenMode = false;
	// Collapsed sidebar rail expands as a hover overlay (read by layout/Sidebar.svelte).
	let sidebarPeekOnHover = true;
	// Sci-fi layer: starfield, reactor, neon, opening titles (components/scifi, scifi.css).
	let scifiEffects = true;
	// The games' touches on the other pages (components/orbit/on.ts).
	let playLayer = true;
	let showUsername = false;
	let showFeaturedAssistantsOnHome = true;
	// New-chat orbit: models shown, core included (Placeholder/ModelOrbit.svelte).
	let modelOrbitCount = MODEL_DECK_MAX;
	let notificationSound = true;
	let showChatTitleInTab = true;
	let textScale: number | null = null;
	let collapseCodeBlocks = false;
	let collapseHistoricalLongResponses = true;
	let showInlineCitations = true;
	let showMessageOutline = true;
	let showFormulaQuickCopyButton = true;
	let expandDetails = false;

	// Chat behavior
	let titleAutoGenerate = true;
	let autoTags = true;
	// Auto-archive: per-user opt-in, counted from the last activity of a chat
	// (backend/open_webui/utils/chat_auto_archive.py reads settings.ui.chatAutoArchive).
	const AUTO_ARCHIVE_DEFAULT_DAYS = 30;
	const AUTO_ARCHIVE_MAX_DAYS = 3650;
	let chatAutoArchiveEnabled = false;
	let chatAutoArchiveDays: number | null = AUTO_ARCHIVE_DEFAULT_DAYS;
	// One-question test chats ("你好", "你能做什么") idle for a day; unset follows
	// the inactivity switch (see get_test_chat_policy in chat_auto_archive.py).
	let chatAutoArchiveTestChats = false;
	// Unset means "follow the inactivity switch" (backend chat_auto_archive.py);
	// only a choice made on this switch is written back.
	let chatAutoArchiveTestChatsExplicit = false;
	let showArchiveInactiveConfirm = false;
	let archiveInactivePreviewCount = 0;
	let archiveInactiveBusy = false;
	let autoFollowUps = true;
	let detectArtifacts = true;
	let svgPreviewAutoOpen = true;
	let htmlVisualArtifacts: HtmlVisualMode = 'force';
	let hideHtmlArtifactCodeBlocks = true;
	let responseAutoCopy = false;
	let responseHtmlFormat = false;
	let scrollOnBranchChange = true;
	let enableMessageQueue = true;
	let temporaryChatByDefault = false;
	let newChatInheritsPreviousState = false;
	let transitionMode: ChatTransitionMode = DEFAULT_CHAT_TRANSITION_MODE;
	let enableAutoScrollOnStreaming = true;
	let autoGenerationRequestWarning = '';
	let keepFollowUpPrompts = false;
	let insertFollowUpPrompt = false;
	let regenerateMenu = true;
	let renderMarkdownInPreviews = true;
	let displayMultiModelResponsesInTabs = false;
	let showFloatingActionButtons = true;
	let floatingActionButtons: Array<{
		id: string;
		label: string;
		input: boolean;
		prompt: string;
	}> | null = null;

	$: autoGenerationRequestWarning = tr(
		'开启后，每次对话除了生成回答，还可能额外发起一次模型请求。若这三项都开启，单次提问可能在短时间内连续触发 3-4 次请求，容易命中模型服务或上游中转站的 RPM / 频率限制，严重时可能被临时封禁。',
		'When enabled, each chat may send one extra model request besides the main response. If all three options are enabled, one message can trigger 3-4 rapid requests, which may hit RPM or rate limits on the model service or upstream proxy and could cause a temporary block.'
	);

	// Input
	let richTextInput = true;
	let showFormattingToolbar = false;
	let insertPromptAsRichText = false;
	let ctrlEnterToSend = false;
	let copyFormatted = true;
	let largeTextAsFile = false;
	let globalSystemPrompt = '';

	// Location / haptics (shown under layout)
	let userLocation = false;
	let hapticFeedback = false;

	// Files
	let imageCompression = false;
	let imageCompressionSize: ImageCompressionSize = { width: '', height: '' };
	let imageCompressionPreset: ImageCompressionPreset = 'custom';

	type PreferenceSectionKey = 'appearance' | 'layout' | 'input' | 'chat';
	type SectionDirtyState = Record<PreferenceSectionKey, boolean>;

	type SectionSnapshot = {
		appearance: {
			selectedTheme: string;
			accentColor: AccentId;
			highContrastMode: boolean;
			highlighterTheme: string;
			lang: string;
			backgroundImageUrl: string | null;
			mermaidTheme: MermaidThemeId;
			textScale: number | null;
			transitionMode: ChatTransitionMode;
			enableAutoScrollOnStreaming: boolean;
		};
		layout: {
			showChatTitleInTab: boolean;
			showFeaturedAssistantsOnHome: boolean;
			modelOrbitCount: number;
			landingPageMode: string;
			chatBubble: boolean;
			showUsername: boolean;
			widescreenMode: boolean;
			sidebarPeekOnHover: boolean;
			scifiEffects: boolean;
			playLayer: boolean;
			notificationSound: boolean;
			userLocation: boolean;
			hapticFeedback: boolean;
		};
		input: {
			richTextInput: boolean;
			showFormattingToolbar: boolean;
			insertPromptAsRichText: boolean;
			largeTextAsFile: boolean;
			ctrlEnterToSend: boolean;
			globalSystemPrompt: string;
		};
		chat: {
			defaultModelId: string;
			titleAutoGenerate: boolean;
			autoTags: boolean;
			chatAutoArchiveEnabled: boolean;
			chatAutoArchiveDays: number;
			chatAutoArchiveTestChats: boolean;
			chatAutoArchiveTestChatsExplicit: boolean;
			autoFollowUps: boolean;
			detectArtifacts: boolean;
			svgPreviewAutoOpen: boolean;
			htmlVisualArtifacts: HtmlVisualMode;
			hideHtmlArtifactCodeBlocks: boolean;
			responseAutoCopy: boolean;
			scrollOnBranchChange: boolean;
			enableMessageQueue: boolean;
			temporaryChatByDefault: boolean;
			newChatInheritsPreviousState: boolean;
			collapseCodeBlocks: boolean;
			collapseHistoricalLongResponses: boolean;
			responseHtmlFormat: boolean;
			showInlineCitations: boolean;
			showMessageOutline: boolean;
			showFormulaQuickCopyButton: boolean;
			copyFormatted: boolean;
			expandDetails: boolean;
			keepFollowUpPrompts: boolean;
			insertFollowUpPrompt: boolean;
			regenerateMenu: boolean;
			renderMarkdownInPreviews: boolean;
			displayMultiModelResponsesInTabs: boolean;
			showFloatingActionButtons: boolean;
			floatingActionButtons: Array<{
				id: string;
				label: string;
				input: boolean;
				prompt: string;
			}> | null;
			imageCompression: boolean;
			imageCompressionSize: {
				width: string;
				height: string;
			};
		};
	};

	let defaultModelId = '';
	let appearanceSaving = false;
	let layoutSaving = false;
	let inputSaving = false;
	let chatSaving = false;
	let sectionSnapshot: SectionSnapshot;
	let dirtySections: SectionDirtyState = {
		appearance: false,
		layout: false,
		input: false,
		chat: false
	};
	let initialSectionSnapshot: SectionSnapshot | null = null;

	// Admin-only user preferences (still stored per-user)

	const normalizeModelId = (value: string | null | undefined) => String(value ?? '').trim();
	const resolveDefaultModelId = (value: string | null | undefined) => {
		const normalized = normalizeModelId(value);
		if (!normalized) return '';
		return resolveModelSelectionId($models ?? [], normalized, { preserveAmbiguous: true }) || normalized;
	};

	const normalizeImageCompressionSize = (
		value: { width?: string | number | null; height?: string | number | null } | null | undefined
	) => ({
		width: value?.width === null || value?.width === undefined ? '' : String(value.width),
		height: value?.height === null || value?.height === undefined ? '' : String(value.height)
	});

	const imageCompressionPresets: Record<BuiltInImageCompressionPreset, ImageCompressionSize> = {
		auto: { width: '', height: '' },
		standard: { width: '1920', height: '1080' },
		medium: { width: '1280', height: '720' },
		small: { width: '800', height: '600' }
	};

	const normalizeImageCompressionPreset = (value: unknown): ImageCompressionPreset => {
		if (
			value === 'auto' ||
			value === 'standard' ||
			value === 'medium' ||
			value === 'small' ||
			value === 'custom'
		) {
			return value;
		}

		return 'custom';
	};

	const detectPreset = (size: ImageCompressionSize): ImageCompressionPreset => {
		for (const [key, preset] of Object.entries(imageCompressionPresets) as Array<
			[BuiltInImageCompressionPreset, ImageCompressionSize]
		>) {
			if (preset.width === size.width && preset.height === size.height) {
				return key;
			}
		}
		return 'custom';
	};

	const applyPreset = (preset: ImageCompressionPreset) => {
		if (preset !== 'custom') {
			imageCompressionSize = { ...imageCompressionPresets[preset] };
			imageCompressionPreset = preset;
		}
	};

	const handleImageCompressionPresetChange = (event: CustomEvent<{ value: string }>) => {
		const preset = normalizeImageCompressionPreset(event.detail?.value);
		imageCompressionPreset = preset;
		if (preset !== 'custom') {
			applyPreset(preset);
		}
	};

	const getEffectiveDefaultModelId = () => {
		return resolveDefaultModelId($settings?.models?.at(0));
	};

	// Halo: a saved theme change spreads as a circle from the last click (View Transitions,
	// halo.css .halo-theme-vt). Without support, or with reduced motion, it switches at once.
	let lastPointer: { x: number; y: number } | null = null;
	const rememberPointer = (event: PointerEvent) => {
		lastPointer = { x: event.clientX, y: event.clientY };
	};

	const applyTheme = (rawTheme: string, reveal = false) => {
		const _theme = normalizeTheme(rawTheme);
		let themeToApply = _theme;

		if (_theme === 'system') {
			// Framed by the Bookmark Hub, "system" is the Hub's theme (see hub-embed).
			themeToApply = systemPrefersDark() ? 'dark' : 'light';
		}

		// The grays come from the Halo tokens (halo.css). Older builds pinned four of them inline
		// here, which overrode the tokens for the rest of the session; clear any such leftovers.
		for (const step of ['800', '850', '900', '950']) {
			document.documentElement.style.removeProperty(`--color-gray-${step}`);
		}

		const root = document.documentElement;
		const swapClasses = () => {
			themes
				.filter((e) => e !== themeToApply)
				.forEach((e) => {
					e.split(' ').forEach((e) => {
						root.classList.remove(e);
					});
				});

			themeToApply.split(' ').forEach((e) => {
				root.classList.add(e);
			});
		};

		const changesShade = root.classList.contains('dark') !== themeToApply.split(' ').includes('dark');
		if (
			reveal &&
			changesShade &&
			'startViewTransition' in document &&
			!window.matchMedia('(prefers-reduced-motion: reduce)').matches
		) {
			const x = lastPointer?.x ?? window.innerWidth / 2;
			const y = lastPointer?.y ?? window.innerHeight / 2;
			root.style.setProperty('--halo-reveal-x', `${x}px`);
			root.style.setProperty('--halo-reveal-y', `${y}px`);
			root.classList.add('halo-theme-vt');
			const transition = guardViewTransition((document as any).startViewTransition(swapClasses));
			transition.finished.catch(() => {}).finally(() => root.classList.remove('halo-theme-vt'));
		} else {
			swapClasses();
		}

		const metaThemeColor = document.querySelector('meta[name="theme-color"]');
		if (metaThemeColor) {
			if (_theme === 'system') {
				const systemTheme = systemPrefersDark() ? 'dark' : 'light';
				metaThemeColor.setAttribute('content', systemTheme === 'light' ? '#ffffff' : '#0a0b10');
			} else {
				metaThemeColor.setAttribute('content', _theme === 'dark' ? '#0a0b10' : '#ffffff');
			}
		}

		if (typeof window !== 'undefined' && window.applyTheme) {
			window.applyTheme();
		}
	};

	const commitThemeSelection = (rawTheme: string) => {
		const nextTheme = normalizeTheme(rawTheme);
		theme.set(nextTheme);
		applyTheme(nextTheme, true);
	};

	const commitLanguageSelection = async (nextLang: string) => {
		await changeLanguage(nextLang);
	};

	const accentLabel = (id: AccentId) =>
		({
			ion: tr('离子蓝', 'Ion blue'),
			cyan: tr('青', 'Cyan'),
			violet: tr('紫', 'Violet'),
			teal: tr('松绿', 'Teal'),
			rose: tr('玫红', 'Rose')
		})[id];

	const getThemeOptionLabel = (displayName: string, id: string) =>
		id === 'lobe-theme' ? tr('默认主题', 'Default Theme') : displayName;

	const commitTextScaleSelection = (scale: number | null) => {
		setTextScale(scale ?? TEXT_SCALE_DEFAULT);
	};

	// Avoid TS type assertions in Svelte markup expressions (can break parsing depending on tooling).
	const onCtrlEnterBehaviorChange = (e: CustomEvent<{ value: string }>) => {
		ctrlEnterToSend = e.detail.value === 'ctrl_enter';
	};

	const onBackgroundFileChange = async () => {
		if (!inputFiles || inputFiles.length === 0) return;
		const file = inputFiles[0];
		if (!['image/gif', 'image/webp', 'image/jpeg', 'image/png'].includes((file as any)?.type)) {
			inputFiles = null;
			return;
		}

		const reader = new FileReader();
		reader.onload = async (event) => {
			backgroundImageUrl = `${event?.target?.result ?? ''}` || null;
		};
		reader.readAsDataURL(file);
	};

	const clearBackgroundImage = () => {
		backgroundImageUrl = null;
		inputFiles = null;
	};

	const addFloatingAction = () => {
		if (floatingActionButtons === null) {
			floatingActionButtons = [
				{
					id: 'ask',
					label: $i18n.t('Ask'),
					input: true,
					prompt: '{{SELECTED_CONTENT}}\n\n\n{{INPUT_CONTENT}}'
				},
				{
					id: 'explain',
					label: $i18n.t('Explain'),
					input: false,
					prompt: `{{SELECTED_CONTENT}}\n\n\n${$i18n.t('Explain')}`
				}
			];
		}

		let idx = 0;
		let id = 'new-button';
		while ((floatingActionButtons ?? []).some((button) => button.id === id)) {
			idx += 1;
			id = `new-button-${idx}`;
		}

		floatingActionButtons = [
			...(floatingActionButtons ?? []),
			{
				id,
				label: $i18n.t('New Button'),
				input: true,
				prompt: '{{SELECTED_CONTENT}}\n\n\n{{INPUT_CONTENT}}'
			}
		];
	};

	const removeFloatingAction = (id: string) => {
		if (floatingActionButtons === null) {
			return;
		}

		floatingActionButtons = floatingActionButtons.filter((button) => button.id !== id);
		if (floatingActionButtons.length === 0) {
			floatingActionButtons = null;
		}
	};

	const setFloatingActionsMode = (mode: 'default' | 'custom') => {
		floatingActionButtons = mode === 'default' ? null : (floatingActionButtons ?? []);
	};

	const touchFloatingActions = () => {
		floatingActionButtons = cloneSettingsSnapshot(floatingActionButtons);
	};

	const normalizeArchiveDays = (value: unknown): number => {
		const days = Math.floor(Number(value));
		if (!Number.isFinite(days) || days < 1) {
			return AUTO_ARCHIVE_DEFAULT_DAYS;
		}
		return Math.min(days, AUTO_ARCHIVE_MAX_DAYS);
	};

	const commitArchiveDays = () => {
		chatAutoArchiveDays = normalizeArchiveDays(chatAutoArchiveDays);
	};

	// "Archive now" acts on the days shown in the field: count first, then ask, then archive.
	const previewArchiveInactive = async () => {
		if (archiveInactiveBusy) return;
		commitArchiveDays();
		const days = normalizeArchiveDays(chatAutoArchiveDays);
		archiveInactiveBusy = true;
		const preview = await archiveInactiveChats(localStorage.token, { days, dryRun: true }).catch(
			(error) => {
				toast.error(formatError(error));
				return null;
			}
		);
		archiveInactiveBusy = false;
		if (!preview) return;
		if (preview.count === 0) {
			toast.info($i18n.t('No chats have been inactive for {{days}} days.', { days }));
			return;
		}
		archiveInactivePreviewCount = preview.count;
		showArchiveInactiveConfirm = true;
	};

	const archiveInactiveNow = async () => {
		if (archiveInactiveBusy) return;
		const days = normalizeArchiveDays(chatAutoArchiveDays);
		archiveInactiveBusy = true;
		const result = await archiveInactiveChats(localStorage.token, { days }).catch((error) => {
			toast.error(formatError(error));
			return null;
		});
		archiveInactiveBusy = false;
		if (!result) return;
		toast.success($i18n.t('Archived {{count}} chat(s).', { count: result.count }));
		chatListRefreshRevision.update((value) => value + 1);
	};

	const restoreAutoArchived = async () => {
		if (archiveInactiveBusy) return;
		archiveInactiveBusy = true;
		const result = await restoreAutoArchivedChats(localStorage.token).catch((error) => {
			toast.error(formatError(error));
			return null;
		});
		archiveInactiveBusy = false;
		if (!result) return;
		toast.success($i18n.t('Restored {{count}} auto-archived chat(s).', { count: result.count }));
		chatListRefreshRevision.update((value) => value + 1);
	};

	const transitionModeOptions: Array<{ label: string; value: ChatTransitionMode }> = [
		{ label: 'None', value: 'none' },
		{ label: 'Fade In', value: 'fadeIn' },
		{ label: 'Smooth', value: 'smooth' }
	];

	const buildSectionSnapshot = (): SectionSnapshot => ({
		appearance: {
			selectedTheme: normalizeTheme(selectedTheme),
			accentColor: normalizeAccent(accentColor),
			highContrastMode,
			highlighterTheme: normalizeHighlighterTheme(highlighterTheme),
			lang,
			backgroundImageUrl,
			mermaidTheme: normalizeMermaidTheme(mermaidTheme),
			textScale,
			transitionMode,
			enableAutoScrollOnStreaming
		},
		layout: {
			showChatTitleInTab,
			showFeaturedAssistantsOnHome,
			modelOrbitCount: modelDeckSize(modelOrbitCount),
			landingPageMode,
			chatBubble,
			showUsername,
			widescreenMode,
			sidebarPeekOnHover,
			scifiEffects,
			playLayer,
			notificationSound,
			userLocation,
			hapticFeedback
		},
		input: {
			richTextInput,
			showFormattingToolbar,
			insertPromptAsRichText,
			largeTextAsFile,
			ctrlEnterToSend,
			globalSystemPrompt
		},
		chat: {
			defaultModelId: resolveDefaultModelId(defaultModelId),
			titleAutoGenerate,
			autoTags,
			chatAutoArchiveEnabled,
			chatAutoArchiveDays: normalizeArchiveDays(chatAutoArchiveDays),
			chatAutoArchiveTestChats,
			chatAutoArchiveTestChatsExplicit,
			autoFollowUps,
			detectArtifacts,
			svgPreviewAutoOpen,
			htmlVisualArtifacts,
			hideHtmlArtifactCodeBlocks,
			responseAutoCopy,
			scrollOnBranchChange,
			enableMessageQueue,
			temporaryChatByDefault,
			newChatInheritsPreviousState,
			collapseCodeBlocks,
			collapseHistoricalLongResponses,
			responseHtmlFormat,
			showInlineCitations,
			showMessageOutline,
			showFormulaQuickCopyButton,
			copyFormatted,
			expandDetails,
			keepFollowUpPrompts,
			insertFollowUpPrompt,
			regenerateMenu,
			renderMarkdownInPreviews,
			displayMultiModelResponsesInTabs,
			showFloatingActionButtons,
			floatingActionButtons,
			imageCompression,
			imageCompressionSize: normalizeImageCompressionSize(imageCompressionSize)
		}
	});

	const applyAppearanceSnapshot = (snapshot: SectionSnapshot['appearance']) => {
		selectedTheme = normalizeTheme(snapshot.selectedTheme);
		accentColor = normalizeAccent(snapshot.accentColor);
		highContrastMode = snapshot.highContrastMode === true;
		highlighterTheme = normalizeHighlighterTheme(snapshot.highlighterTheme);
		lang = snapshot.lang;
		backgroundImageUrl = snapshot.backgroundImageUrl;
		mermaidTheme = normalizeMermaidTheme(snapshot.mermaidTheme);
		textScale = snapshot.textScale;
		transitionMode = snapshot.transitionMode;
		enableAutoScrollOnStreaming = snapshot.enableAutoScrollOnStreaming;
	};

	const applyLayoutSnapshot = (snapshot: SectionSnapshot['layout']) => {
		showChatTitleInTab = snapshot.showChatTitleInTab;
		showFeaturedAssistantsOnHome = snapshot.showFeaturedAssistantsOnHome;
		modelOrbitCount = modelDeckSize(snapshot.modelOrbitCount);
		landingPageMode = snapshot.landingPageMode;
		chatBubble = snapshot.chatBubble;
		showUsername = snapshot.showUsername;
		widescreenMode = snapshot.widescreenMode;
		sidebarPeekOnHover = snapshot.sidebarPeekOnHover ?? true;
		scifiEffects = snapshot.scifiEffects ?? true;
		playLayer = snapshot.playLayer ?? true;
		notificationSound = snapshot.notificationSound;
		userLocation = snapshot.userLocation;
		hapticFeedback = snapshot.hapticFeedback;
	};

	const applyInputSnapshot = (snapshot: SectionSnapshot['input']) => {
		richTextInput = snapshot.richTextInput;
		showFormattingToolbar = snapshot.showFormattingToolbar;
		insertPromptAsRichText = snapshot.insertPromptAsRichText;
		largeTextAsFile = snapshot.largeTextAsFile;
		ctrlEnterToSend = snapshot.ctrlEnterToSend;
		globalSystemPrompt = snapshot.globalSystemPrompt;
	};

	const applyChatSnapshot = (snapshot: SectionSnapshot['chat']) => {
		defaultModelId = resolveDefaultModelId(snapshot.defaultModelId);
		titleAutoGenerate = snapshot.titleAutoGenerate;
		autoTags = snapshot.autoTags;
		chatAutoArchiveEnabled = snapshot.chatAutoArchiveEnabled ?? false;
		chatAutoArchiveDays = normalizeArchiveDays(snapshot.chatAutoArchiveDays);
		chatAutoArchiveTestChats = snapshot.chatAutoArchiveTestChats ?? false;
		chatAutoArchiveTestChatsExplicit = snapshot.chatAutoArchiveTestChatsExplicit ?? false;
		autoFollowUps = snapshot.autoFollowUps;
		detectArtifacts = snapshot.detectArtifacts;
		svgPreviewAutoOpen = snapshot.svgPreviewAutoOpen;
		htmlVisualArtifacts = snapshot.htmlVisualArtifacts;
		hideHtmlArtifactCodeBlocks = snapshot.hideHtmlArtifactCodeBlocks;
		responseAutoCopy = snapshot.responseAutoCopy;
		scrollOnBranchChange = snapshot.scrollOnBranchChange;
		enableMessageQueue = snapshot.enableMessageQueue;
		temporaryChatByDefault = snapshot.temporaryChatByDefault;
		newChatInheritsPreviousState = snapshot.newChatInheritsPreviousState;
		collapseCodeBlocks = snapshot.collapseCodeBlocks;
		collapseHistoricalLongResponses = snapshot.collapseHistoricalLongResponses;
		responseHtmlFormat = snapshot.responseHtmlFormat;
		showInlineCitations = snapshot.showInlineCitations;
		showMessageOutline = snapshot.showMessageOutline;
		showFormulaQuickCopyButton = snapshot.showFormulaQuickCopyButton;
		copyFormatted = snapshot.copyFormatted;
		expandDetails = snapshot.expandDetails;
		keepFollowUpPrompts = snapshot.keepFollowUpPrompts;
		insertFollowUpPrompt = snapshot.insertFollowUpPrompt;
		regenerateMenu = snapshot.regenerateMenu;
		renderMarkdownInPreviews = snapshot.renderMarkdownInPreviews;
		displayMultiModelResponsesInTabs = snapshot.displayMultiModelResponsesInTabs;
		showFloatingActionButtons = snapshot.showFloatingActionButtons;
		floatingActionButtons = cloneSettingsSnapshot(snapshot.floatingActionButtons);
		imageCompression = snapshot.imageCompression;
		imageCompressionSize = cloneSettingsSnapshot(snapshot.imageCompressionSize);
	};

	$: {
		selectedTheme;
		accentColor;
		highContrastMode;
		highlighterTheme;
		lang;
		backgroundImageUrl;
		mermaidTheme;
		textScale;
		defaultModelId;
		showChatTitleInTab;
		showFeaturedAssistantsOnHome;
		modelOrbitCount;
		landingPageMode;
		chatBubble;
		showUsername;
		widescreenMode;
		sidebarPeekOnHover;
		scifiEffects;
		playLayer;
		notificationSound;
		richTextInput;
		showFormattingToolbar;
		insertPromptAsRichText;
		largeTextAsFile;
		ctrlEnterToSend;
		globalSystemPrompt;
		titleAutoGenerate;
		autoTags;
		chatAutoArchiveEnabled;
		chatAutoArchiveDays;
		chatAutoArchiveTestChats;
		chatAutoArchiveTestChatsExplicit;
		autoFollowUps;
		detectArtifacts;
		svgPreviewAutoOpen;
		htmlVisualArtifacts;
		hideHtmlArtifactCodeBlocks;
		responseAutoCopy;
		scrollOnBranchChange;
		enableMessageQueue;
		temporaryChatByDefault;
		newChatInheritsPreviousState;
		transitionMode;
		enableAutoScrollOnStreaming;
		collapseCodeBlocks;
		collapseHistoricalLongResponses;
		responseHtmlFormat;
		showInlineCitations;
		showMessageOutline;
		showFormulaQuickCopyButton;
		copyFormatted;
		expandDetails;
		keepFollowUpPrompts;
		insertFollowUpPrompt;
		regenerateMenu;
		renderMarkdownInPreviews;
		displayMultiModelResponsesInTabs;
		showFloatingActionButtons;
		floatingActionButtons;
		hapticFeedback;
		imageCompression;
		imageCompressionSize;
		userLocation;
		sectionSnapshot = buildSectionSnapshot();
	}
	$: dirtySections = initialSectionSnapshot
		? {
				appearance: !isSettingsSnapshotEqual(
					sectionSnapshot.appearance,
					initialSectionSnapshot.appearance
				),
				layout: !isSettingsSnapshotEqual(sectionSnapshot.layout, initialSectionSnapshot.layout),
				input: !isSettingsSnapshotEqual(sectionSnapshot.input, initialSectionSnapshot.input),
				chat: !isSettingsSnapshotEqual(sectionSnapshot.chat, initialSectionSnapshot.chat)
			}
		: {
				appearance: false,
				layout: false,
				input: false,
				chat: false
			};

	// Per-section dirty change dispatch for parent page shell
	$: dispatch('sectionDirtyChange', { sections: dirtySections });

	// Dirty / save / reset API for the page shell, whose header holds the only save bar
	$: anyDirty = Object.values(dirtySections).some(Boolean);
	let lastDirtyState: boolean | null = null;
	$: if (anyDirty !== lastDirtyState) {
		lastDirtyState = anyDirty;
		dispatch('dirtyChange', { value: anyDirty });
	}

	export const getSectionSaving = (section: SectionKey): boolean => {
		switch (section) {
			case 'appearance': return appearanceSaving;
			case 'layout': return layoutSaving;
			case 'input': return inputSaving;
			case 'chat': return chatSaving;
		}
	};

	// Per-section save/reset exports for parent page shell
	export const saveSection = async (section: SectionKey) => {
		switch (section) {
			case 'appearance': return saveAppearanceChanges();
			case 'layout': return saveLayoutChanges();
			case 'input': return saveInputChanges();
			case 'chat': return saveChatChanges();
		}
	};

	export const resetSection = async (section: SectionKey) => {
		switch (section) {
			case 'appearance': return resetAppearanceChanges();
			case 'layout': return resetLayoutChanges();
			case 'input': return resetInputChanges();
			case 'chat': return resetChatChanges();
		}
	};

	export const save = async () => {
		if (dirtySections.appearance) await saveAppearanceChanges();
		if (dirtySections.layout) await saveLayoutChanges();
		if (dirtySections.input) await saveInputChanges();
		if (dirtySections.chat) await saveChatChanges();
	};

	export const reset = async () => {
		resetAppearanceChanges();
		resetLayoutChanges();
		resetInputChanges();
		resetChatChanges();
	};

	const syncSectionBaseline = () => {
		initialSectionSnapshot = cloneSettingsSnapshot(buildSectionSnapshot());
	};

	// Only the submitted section becomes clean. A timed resync of the whole form
	// also absorbed fast edits and drafts on other tabs.
	const updateSectionBaseline = <K extends PreferenceSectionKey>(
		section: K,
		saved: SectionSnapshot[K] = buildSectionSnapshot()[section]
	) => {
		if (!initialSectionSnapshot) {
			syncSectionBaseline();
			return;
		}

		initialSectionSnapshot = {
			...initialSectionSnapshot,
			[section]: cloneSettingsSnapshot(saved)
		};
	};

	const syncUserLocationPreference = async () => {
		if (!userLocation) {
			return;
		}

		const position = await getUserPosition().catch((error) => {
			toast.error(error?.message ?? String(error));
			return null;
		});

		if (!position) {
			userLocation = false;
			return;
		}

		await updateUserInfo(localStorage.token, { location: position });
	};

	const saveAppearanceChanges = async () => {
		if (appearanceSaving) return;

		appearanceSaving = true;
		try {
			const saved = buildSectionSnapshot().appearance;
			const { selectedTheme: savedTheme, lang: savedLang, ...patch } = saved;
			await saveSettings(patch);
			localStorage.setItem('theme', savedTheme);
			commitThemeSelection(savedTheme);
			await commitLanguageSelection(savedLang);
			commitTextScaleSelection(saved.textScale);
			await tick();
			updateSectionBaseline('appearance', saved);
			dispatch('save');
		} finally {
			appearanceSaving = false;
		}
	};

	const saveLayoutChanges = async () => {
		if (layoutSaving) return;

		layoutSaving = true;
		try {
			await syncUserLocationPreference();

			const payload: Record<string, any> = {
				showChatTitleInTab,
				showFeaturedAssistantsOnHome,
				modelOrbitCount: modelDeckSize(modelOrbitCount),
				landingPageMode,
				chatBubble,
				showUsername,
				widescreenMode,
				notificationSound,
				sidebarPeekOnHover,
				scifiEffects,
				playLayer,
				userLocation,
				hapticFeedback
			};

			await saveSettings(payload);
			await tick();
			updateSectionBaseline('layout');
			dispatch('save');
		} finally {
			layoutSaving = false;
		}
	};

	const saveInputChanges = async () => {
		if (inputSaving) return;

		inputSaving = true;
		try {
			await saveSettings({
				richTextInput,
				showFormattingToolbar,
				insertPromptAsRichText,
				largeTextAsFile,
				ctrlEnterToSend,
				system: globalSystemPrompt.trim() ? globalSystemPrompt : ''
			});
			await tick();
			updateSectionBaseline('input');
			dispatch('save');
		} finally {
			inputSaving = false;
		}
	};

	const saveChatChanges = async () => {
		if (chatSaving) return;

		chatSaving = true;
		try {
			chatAutoArchiveDays = normalizeArchiveDays(chatAutoArchiveDays);
			const resolvedDefaultModelId = resolveDefaultModelId(defaultModelId);
			await saveSettings({
				models: resolvedDefaultModelId ? [resolvedDefaultModelId] : [],
				title: {
					...($settings?.title ?? {}),
					auto: titleAutoGenerate
				},
				autoTags,
				chatAutoArchive: {
					enabled: chatAutoArchiveEnabled,
					days: chatAutoArchiveDays,
					...(chatAutoArchiveTestChatsExplicit ? { testChats: chatAutoArchiveTestChats } : {})
				},
				autoFollowUps,
				detectArtifacts,
				svgPreviewAutoOpen,
				htmlVisualArtifacts,
				hideHtmlArtifactCodeBlocks,
				responseAutoCopy,
				scrollOnBranchChange,
				enableMessageQueue,
				temporaryChatByDefault,
				newChatInheritsPreviousState,
				collapseCodeBlocks,
				collapseHistoricalLongResponses,
				responseHtmlFormat,
				showInlineCitations,
				showMessageOutline,
				showFormulaQuickCopyButton,
				copyFormatted,
				copyFormattedUserSet: true,
				expandDetails,
				keepFollowUpPrompts,
				insertFollowUpPrompt,
				regenerateMenu,
				renderMarkdownInPreviews,
				displayMultiModelResponsesInTabs,
				showFloatingActionButtons,
				floatingActionButtons,
				imageCompression,
				imageCompressionSize: normalizeImageCompressionSize(imageCompressionSize)
			});
			await tick();
			updateSectionBaseline('chat');
			dispatch('save');
		} finally {
			chatSaving = false;
		}
	};

	const resetAppearanceChanges = () => {
		if (!initialSectionSnapshot) return;
		applyAppearanceSnapshot(cloneSettingsSnapshot(initialSectionSnapshot.appearance));
	};

	const resetLayoutChanges = () => {
		if (!initialSectionSnapshot) return;
		applyLayoutSnapshot(cloneSettingsSnapshot(initialSectionSnapshot.layout));
	};

	const resetInputChanges = () => {
		if (!initialSectionSnapshot) return;
		applyInputSnapshot(cloneSettingsSnapshot(initialSectionSnapshot.input));
	};

	const resetChatChanges = () => {
		if (!initialSectionSnapshot) return;
		applyChatSnapshot(cloneSettingsSnapshot(initialSectionSnapshot.chat));
	};

	$: if (($models?.length ?? 0) > 0 && defaultModelId) {
		const resolved = resolveDefaultModelId(defaultModelId);
		if (resolved && resolved !== defaultModelId) {
			// Model metadata can arrive after the form. Resolving a stored alias is not an edit.
			if (initialSectionSnapshot?.chat.defaultModelId === defaultModelId) {
				initialSectionSnapshot.chat.defaultModelId = resolved;
			}
			defaultModelId = resolved;
		}
	}

	onMount(async () => {
		modelsLoading = true;
		modelsLoadError = null;
		const modelsPromise = getModels()
			.catch((error) => {
				console.error('Failed to load models for interface preferences', error);
				modelsLoadError =
					typeof error === 'string'
						? error
						: error instanceof Error
							? error.message
							: 'Failed to load models';
			})
			.finally(() => {
				modelsLoading = false;
			});

		const languagesPromise = getLanguages().catch((error) => {
			console.error('Failed to load languages', error);
			return [];
		});

		// Appearance
		selectedTheme = normalizeTheme(localStorage.theme);
		if (localStorage.theme !== selectedTheme) {
			localStorage.theme = selectedTheme;
			applyTheme(selectedTheme);
		}
		accentColor = normalizeAccent($settings?.accentColor);
		highContrastMode = $settings?.highContrastMode === true;
		languages = await languagesPromise;
		highlighterTheme = normalizeHighlighterTheme(
			$settings?.highlighterTheme ?? DEFAULT_HIGHLIGHTER_THEME
		);
		lang = $i18n.language;
		mermaidTheme = normalizeMermaidTheme($settings?.mermaidTheme ?? DEFAULT_MERMAID_THEME);

		titleAutoGenerate = $settings?.title?.auto ?? true;
		autoTags = $settings?.autoTags ?? true;
		chatAutoArchiveEnabled = $settings?.chatAutoArchive?.enabled === true;
		chatAutoArchiveDays = normalizeArchiveDays(
			$settings?.chatAutoArchive?.days ?? AUTO_ARCHIVE_DEFAULT_DAYS
		);
		const storedTestChats = $settings?.chatAutoArchive?.testChats;
		chatAutoArchiveTestChatsExplicit = typeof storedTestChats === 'boolean';
		chatAutoArchiveTestChats =
			typeof storedTestChats === 'boolean' ? storedTestChats : chatAutoArchiveEnabled;
		autoFollowUps = $settings?.autoFollowUps ?? true;

		detectArtifacts = $settings?.detectArtifacts ?? true;
		svgPreviewAutoOpen = $settings?.svgPreviewAutoOpen ?? ($settings?.detectArtifacts ?? true);
		htmlVisualArtifacts = normalizeHtmlVisualMode($settings?.htmlVisualArtifacts);
		hideHtmlArtifactCodeBlocks = $settings?.hideHtmlArtifactCodeBlocks ?? true;
		responseAutoCopy = $settings?.responseAutoCopy ?? false;
		showChatTitleInTab = $settings?.showChatTitleInTab ?? true;
		enableMessageQueue = $settings?.enableMessageQueue ?? true;
		temporaryChatByDefault = $settings?.temporaryChatByDefault ?? false;
		newChatInheritsPreviousState = $settings?.newChatInheritsPreviousState ?? false;
		transitionMode = resolveChatTransitionMode($settings);
		enableAutoScrollOnStreaming = $settings?.enableAutoScrollOnStreaming ?? true;
		keepFollowUpPrompts = $settings?.keepFollowUpPrompts ?? false;
		insertFollowUpPrompt = $settings?.insertFollowUpPrompt ?? false;
		regenerateMenu = $settings?.regenerateMenu ?? true;
		renderMarkdownInPreviews = $settings?.renderMarkdownInPreviews ?? true;
		displayMultiModelResponsesInTabs = $settings?.displayMultiModelResponsesInTabs ?? false;
		showFloatingActionButtons = $settings?.showFloatingActionButtons ?? true;
		floatingActionButtons = $settings?.floatingActionButtons ?? null;

		showUsername = $settings?.showUsername ?? false;
		showFeaturedAssistantsOnHome = $settings?.showFeaturedAssistantsOnHome ?? true;
		modelOrbitCount = modelDeckSize($settings?.modelOrbitCount);

		richTextInput = $settings?.richTextInput ?? true;
		showFormattingToolbar = $settings?.showFormattingToolbar ?? false;
		insertPromptAsRichText = $settings?.insertPromptAsRichText ?? false;
		largeTextAsFile = $settings?.largeTextAsFile ?? false;
		copyFormatted = resolveCopyFormattedPreference($settings);
		globalSystemPrompt = $settings?.system ?? '';

		collapseCodeBlocks = $settings?.collapseCodeBlocks ?? false;
		collapseHistoricalLongResponses = $settings?.collapseHistoricalLongResponses ?? true;
		responseHtmlFormat = $settings?.responseHtmlFormat ?? false;
		showInlineCitations = $settings?.showInlineCitations ?? true;
		showMessageOutline = $settings?.showMessageOutline ?? true;
		showFormulaQuickCopyButton = $settings?.showFormulaQuickCopyButton ?? true;
		expandDetails = $settings?.expandDetails ?? false;

		landingPageMode = $settings?.landingPageMode ?? '';
		chatBubble = $settings?.chatBubble ?? true;
		widescreenMode = $settings?.widescreenMode ?? false;
		sidebarPeekOnHover = $settings?.sidebarPeekOnHover ?? true;
		scifiEffects = $settings?.scifiEffects ?? true;
		playLayer = $settings?.playLayer ?? true;
		scrollOnBranchChange = $settings?.scrollOnBranchChange ?? true;
		userLocation = $settings?.userLocation ?? false;

		notificationSound = $settings?.notificationSound ?? true;
		textScale = $settings?.textScale ?? null;
		setTextScale(textScale ?? TEXT_SCALE_DEFAULT);

		hapticFeedback = $settings?.hapticFeedback ?? false;
		ctrlEnterToSend = $settings?.ctrlEnterToSend ?? false;

		// Never set means the default: big photos are made smaller (utils/image-compression.ts).
		imageCompression = $settings?.imageCompression ?? true;
		imageCompressionSize = normalizeImageCompressionSize($settings?.imageCompressionSize);
		imageCompressionPreset = detectPreset(imageCompressionSize);

		defaultModelId = getEffectiveDefaultModelId();

		backgroundImageUrl = $settings?.backgroundImageUrl ?? null;

		await tick();
		syncSectionBaseline();
		loading = false;

		void modelsPromise;
	});

	onMount(() => {
		document.addEventListener('pointerdown', rememberPointer, true);
	});

	onDestroy(() => {
		if (typeof document !== 'undefined') {
			document.removeEventListener('pointerdown', rememberPointer, true);
		}
	});
</script>


<ConfirmDialog
	bind:show={showArchiveInactiveConfirm}
	title={$i18n.t('Archive inactive chats?')}
	message={$i18n.t(
		'Archive {{count}} chat(s) with no activity for {{days}} days? They can be restored from Archived Chats.',
		{ count: archiveInactivePreviewCount, days: normalizeArchiveDays(chatAutoArchiveDays) }
	)}
	on:confirm={() => {
		void archiveInactiveNow();
	}}
/>

{#if loading}
	<div class="h-full w-full flex justify-center items-center">
		<Spinner className="size-5" />
	</div>
{:else}
	<div class="flex flex-col space-y-3 text-sm">
		<input
			bind:this={filesInputElement}
			bind:files={inputFiles}
			type="file"
			hidden
			accept="image/*"
			on:change={onBackgroundFileChange}
		/>

		{#if activeSection === 'appearance'}
			<div class="space-y-3">
				<div class="space-y-2">
					<div class="glass-item p-4">
						<div class="text-sm font-medium mb-2">{$i18n.t('Theme')}</div>
						<ThemeSelector bind:value={selectedTheme} />
					</div>
					<div class="glass-item p-4">
						<div class="flex flex-wrap items-center justify-between gap-3">
							<div class="min-w-0 flex-[1_1_14rem]">
								<div class="text-sm font-medium">{tr('主题色', 'Accent color')}</div>
								<p class="mt-1 text-xs leading-5 text-gray-500 dark:text-gray-400">
									{tr(
										'按钮、链接、选中和焦点的颜色；光环和标志保持原样。',
										'Buttons, links, selection and focus; the halo and the mark stay as they are.'
									)}
								</p>
							</div>
							<div class="halo-accent-picker" role="radiogroup" aria-label={tr('主题色', 'Accent color')}>
								{#each ACCENT_IDS as id}
									<label title={accentLabel(id)}>
										<input
											type="radio"
											name="halo-accent"
											value={id}
											bind:group={accentColor}
											aria-label={accentLabel(id)}
											style="--swatch: {ACCENT_SWATCHES[id]}"
										/>
										<span>{accentLabel(id)}</span>
									</label>
								{/each}
							</div>
						</div>
					</div>
					<div class="glass-item px-4 py-3">
						<div class="flex items-start justify-between gap-4">
							<div class="min-w-0">
								<div class="text-sm font-medium">{tr('高对比度', 'High contrast')}</div>
								<p class="mt-1 text-xs leading-5 text-gray-500 dark:text-gray-400">
									{tr(
										'加深次要文字和分隔线，焦点框加粗。系统开了「增强对比度」时会自动打开。',
										'Darker secondary text and dividers, a thicker focus ring. Turns on by itself when the system asks for more contrast.'
									)}
								</p>
							</div>
							<Switch bind:state={highContrastMode} ariaLabel={tr('高对比度', 'High contrast')} />
						</div>
					</div>
					<div class="glass-item p-4 space-y-4">
						<div
							class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between"
						>
							<div class="text-sm font-medium">
								{$i18n.t('Code Highlight Theme')}
							</div>
							<HaloSelect
								bind:value={highlighterTheme}
								className="w-full sm:w-72"
								searchEnabled={true}
								searchPlaceholder={$i18n.t('Search')}
								noResultsText={$i18n.t('No results found')}
								options={LOBE_HIGHLIGHTER_THEMES.map((item) => ({
									value: item.id,
									label: getThemeOptionLabel(item.displayName, item.id)
								}))}
							/>
						</div>
						<CodeHighlightThemePreview themeId={highlighterTheme} />
					</div>
					<div class="glass-item p-4 space-y-4">
						<div
							class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between"
						>
							<div class="text-sm font-medium">
								{$i18n.t('Mermaid Theme')}
							</div>
							<HaloSelect
								bind:value={mermaidTheme}
								className="w-full sm:w-72"
								options={LOBE_MERMAID_THEMES.map((item) => ({
									value: item.id,
									label: getThemeOptionLabel(item.displayName, item.id)
								}))}
							/>
						</div>
						<MermaidThemePreview themeId={mermaidTheme} />
					</div>
					<div class="space-y-2">
						<div class="glass-item px-4 py-4 space-y-4">
							<div
								class="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between"
							>
								<div class="space-y-1">
									<div class="text-sm font-medium">
										{$i18n.t('Transition Animation')}
									</div>
									<div class="text-xs text-gray-500 dark:text-gray-400">
										{$i18n.t('Choose how streaming chat messages appear')}
									</div>
								</div>
								<div
									class="inline-flex items-center gap-1 self-start rounded-xl border border-gray-200/70 bg-white/90 p-1 shadow-xs dark:border-gray-700/60 dark:bg-gray-900/70"
								>
									{#each transitionModeOptions as option}
										<button
											type="button"
											class={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
												transitionMode === option.value
													? 'bg-white text-gray-900 shadow-sm dark:bg-gray-700 dark:text-white'
													: 'text-gray-500 hover:text-gray-800 dark:text-gray-400 dark:hover:text-gray-100'
											}`}
											on:click={() => {
												transitionMode = option.value;
											}}
										>
											{$i18n.t(option.label)}
										</button>
									{/each}
								</div>
							</div>
							{#key transitionMode}
								<ChatTransitionPreview mode={transitionMode} />
							{/key}
						</div>
						<div class="flex items-center justify-between glass-item px-4 py-3">
							<div class="space-y-1">
								<div class="text-sm font-medium">
									{$i18n.t('Auto-scroll during streaming')}
								</div>
								<div class="text-xs text-gray-500 dark:text-gray-400">
									{$i18n.t('Keep the viewport pinned to the latest tokens while the reply is streaming')}
								</div>
							</div>
							<Switch bind:state={enableAutoScrollOnStreaming} />
						</div>
					</div>
					<div class="flex items-center justify-between glass-item px-4 py-3">
						<div class="text-sm font-medium">
							{$i18n.t('Language')}
						</div>
						<HaloSelect
							bind:value={lang}
							options={languages.map((l) => ({ value: l['code'], label: l['title'] }))}
						/>
					</div>
					<div class="glass-item p-4">
						<div
							class="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between"
						>
							<div class="text-sm font-medium">
								{$i18n.t('Chat Background Image')}
							</div>
							<div class="flex flex-wrap items-center gap-2 shrink-0">
								<button
									type="button"
									class="px-3 py-2 text-sm rounded-lg border border-gray-200 dark:border-gray-700 hover:bg-black/5 dark:hover:bg-white/5 transition"
									on:click={() => filesInputElement?.click()}
								>
									{$i18n.t('Choose')}
								</button>
								<button
									type="button"
									class="px-3 py-2 text-sm rounded-lg border border-gray-200 dark:border-gray-700 hover:bg-black/5 dark:hover:bg-white/5 transition"
									on:click={clearBackgroundImage}
								>
									{$i18n.t('Clear')}
								</button>
							</div>
						</div>
						{#if backgroundImageUrl}
							<div
								class="mt-3 rounded-lg overflow-hidden border border-gray-200 dark:border-gray-800"
							>
								<img
									src={backgroundImageUrl}
									alt="Background"
									class="w-full h-40 object-cover"
								/>
							</div>
						{:else}
							<div class="mt-3 text-xs text-gray-500">
								{$i18n.t('No background image selected.')}
							</div>
						{/if}
					</div>

					<div class="flex items-center justify-between glass-item px-4 py-3">
						<div class="text-sm font-medium">
							{$i18n.t('UI Scale')}
						</div>
						<div class="flex items-center gap-2.5 min-w-[16rem]">
							{#if textScale !== null}
								<input
									class="flex-1 h-1.5 accent-blue-500 cursor-pointer"
									type="range"
									min={TEXT_SCALE_MIN}
									max={TEXT_SCALE_MAX}
									step={0.01}
									bind:value={textScale}
								/>
								<span
									class="text-xs font-mono text-gray-500 dark:text-gray-400 w-10 text-right tabular-nums"
									>{Math.round((textScale ?? TEXT_SCALE_DEFAULT) * 100)}%</span
								>
							{/if}
							<button
								type="button"
								class="px-2.5 py-1 text-xs rounded-md border transition whitespace-nowrap
											{textScale === null
									? 'border-blue-300 dark:border-blue-600 bg-blue-50 dark:bg-blue-900/30 text-blue-600 dark:text-blue-400'
									: 'border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-300 hover:bg-black/5 dark:hover:bg-white/5'}"
								on:click={() => {
									textScale = textScale === null ? TEXT_SCALE_DEFAULT : null;
								}}
							>
								{textScale === null ? $i18n.t('Default') : $i18n.t('Reset')}
							</button>
						</div>
					</div>

				</div>
			</div>
		{:else if activeSection === 'layout'}
			<div
				class="space-y-3"
			>
			<div class="space-y-2">
				<div class="flex items-center justify-between glass-item px-4 py-3">
					<div class="text-sm font-medium">
						{$i18n.t('Landing Page Mode')}
					</div>
					<HaloSelect
						bind:value={landingPageMode}
						options={[
							{ value: '', label: $i18n.t('Default') },
							{ value: 'chat', label: $i18n.t('Chat') }
						]}
					/>
				</div>

				<div class="flex items-center justify-between glass-item px-4 py-3">
					<div class="text-sm font-medium">
						{$i18n.t('Show featured assistants on home page')}
					</div>
					<Switch
						bind:state={showFeaturedAssistantsOnHome}
					/>
				</div>

				<div class="glass-item px-4 py-3">
					<div class="flex items-center justify-between gap-4">
						<div class="min-w-0">
							<label for="model-orbit-count" class="text-sm font-medium">
								{tr('首页模型数量', 'Models on the home page')}
							</label>
							<p class="mt-1 text-xs leading-5 text-gray-500 dark:text-gray-400">
								{tr(
									`新对话页轨道上显示几个模型（含中间 1 个），${MODEL_DECK_MIN}–${MODEL_DECK_LIMIT}，默认 ${MODEL_DECK_MAX}。置顶的模型排在前面；超过 8 个时节点和名字会缩小，只显示模型名。其余模型在左上角菜单里选。`,
									`How many models the orbit on a new chat shows, the centre one included: ${MODEL_DECK_MIN}–${MODEL_DECK_LIMIT}, ${MODEL_DECK_MAX} by default. Pinned models come first; above 8 the nodes and labels shrink and show only the name. The rest stay in the model menu.`
								)}
							</p>
						</div>
						<input
							id="model-orbit-count"
							bind:value={modelOrbitCount}
							on:change={() => (modelOrbitCount = modelDeckSize(modelOrbitCount))}
							type="number"
							min={MODEL_DECK_MIN}
							max={MODEL_DECK_LIMIT}
							step="1"
							class="w-20 shrink-0 dark:bg-gray-850 rounded-lg px-3 py-2 text-sm bg-gray-50 outline-none border border-gray-200 dark:border-gray-700 text-center"
						/>
					</div>
				</div>

				<div class="flex items-center justify-between glass-item px-4 py-3">
					<div class="text-sm font-medium">
						{$i18n.t('Widescreen Mode')}
					</div>
					<Switch
						bind:state={widescreenMode}
					/>
				</div>

				<div class="glass-item px-4 py-3">
					<div class="flex items-center justify-between gap-4">
						<div class="min-w-0">
							<div class="text-sm font-medium">
								{$i18n.t('Expand collapsed sidebar on hover')}
							</div>
							<p class="mt-1 text-xs leading-5 text-gray-500 dark:text-gray-400">
								{tr(
									'侧栏折叠时，鼠标在图标栏上停留约 0.2 秒会以浮层临时展开完整侧栏，移开或按 Esc 即收回，不改变折叠状态。',
									'While the sidebar is collapsed, resting the pointer on the rail for about 0.2s opens the full sidebar as an overlay. It closes when the pointer leaves or on Esc and does not change the collapsed state.'
								)}
							</p>
						</div>
						<Switch bind:state={sidebarPeekOnHover} />
					</div>
				</div>

				<div class="glass-item px-4 py-3">
					<div class="flex items-start justify-between gap-4">
						<div class="min-w-0">
							<div class="text-sm font-medium">{tr('科幻特效', 'Sci-fi effects')}</div>
							<p class="mt-1 text-xs leading-5 text-gray-500 dark:text-gray-400">
								{tr(
									'星空背景、首页全息光环、霓虹输入框、新对话跃迁和开场动画（最多每 6 小时一次，点击即跳过）；讨论台、协作台和生图工作台的全息徽记、仪表面板与扫描动效。关掉即回到简洁外观；系统开了「减弱动态效果」时只保留静态画面。',
									'Starfield backdrop, holographic halo on the home screen, neon composer, a jump on new chats and opening titles (at most every 6 hours, a click skips); holographic emblems, instrument panels and scans on the Discuss, Teams and Image Studio pages. Off returns to the plain look; with reduced motion only still frames remain.'
								)}
							</p>
						</div>
						<Switch bind:state={scifiEffects} />
					</div>
				</div>

				<div class="glass-item px-4 py-3">
					<div class="flex items-start justify-between gap-4">
						<div class="min-w-0">
							<div class="text-sm font-medium">{tr('游戏点缀', 'Game touches')}</div>
							<p class="mt-1 text-xs leading-5 text-gray-500 dark:text-gray-400">
								{tr(
									'执行中的任务变成一场战斗（精答、讨论、生图和协作台也是，点「收起」变回窄条）、侧栏里的飞船、队友当面提问、官方额度的燃料舱、报告下面的补给箱和邮票、新对话页的今日三件事、图库的画册、协作台的闯关条、成就和每周颁奖的提醒，对比、讨论和视频里先盖住再揭晓的玩法，以及换上的启动画面和完成音效。只有你按下的按钮才会影响任务；关掉后这些都不出现，边看边标、举牌、抽查出处和补查照样能用，星港也照样能从任务收件箱和图库进去。',
									'Running work as a fight (answers, discussions, images and teams too; “收起” folds it to the strip), the ships in the sidebar, pilots who ask in person, the official quotas as fuel, the crate and the stamp under a report, the three things of the day on the new-chat page, the gallery’s albums, the raid of a team, word of medals and weekly awards, what is covered first and shown later in comparisons, discussions and videos, and the start screen and sound you put on. Only a button you press changes a task. Off hides all of it; marking a video, challenging a speaker, checking sources and looking one question up again stay, and so does the Star Port itself.'
								)}
							</p>
							{#if playLayer}
								<div class="mt-2 flex flex-wrap gap-2">
									<button
										type="button"
										class="workspace-chip"
										data-halo-open-wardrobe
										on:click={async () => (await import('$lib/components/orbit/launch')).launch('wardrobe')}
										>{tr('打开装扮间', 'Open the wardrobe')}</button
									>
									<button
										type="button"
										class="workspace-chip"
										data-halo-open-feats
										on:click={async () => (await import('$lib/components/orbit/launch')).launch('feats')}
										>{tr('打开成就墙', 'Open the medals')}</button
									>
								</div>
							{/if}
						</div>
						<Switch bind:state={playLayer} />
					</div>
				</div>

				<div class="flex items-center justify-between glass-item px-4 py-3">
					<div class="text-sm font-medium">
						{$i18n.t('Notification Sound')}
					</div>
					<Switch
						bind:state={notificationSound}
					/>
				</div>

				<div class="flex items-center justify-between glass-item px-4 py-3">
					<div class="text-sm font-medium">
						{$i18n.t('Chat Bubble UI')}
					</div>
					<Switch
						bind:state={chatBubble}
					/>
				</div>

				{#if !chatBubble}
					<div class="flex items-center justify-between glass-item px-4 py-3">
						<div class="text-sm font-medium">
							{$i18n.t('Display the username instead of You in the Chat')}
						</div>
						<Switch
							bind:state={showUsername}
						/>
					</div>
				{/if}

				<div class="flex items-center justify-between glass-item px-4 py-3">
					<div class="text-sm font-medium">
						{$i18n.t('Display chat title in tab')}
					</div>
					<Switch
						bind:state={showChatTitleInTab}
					/>
				</div>

				<div class="flex items-center justify-between glass-item px-4 py-3">
					<div class="text-sm font-medium">
						{$i18n.t('Allow User Location')}
					</div>
					<Switch bind:state={userLocation} />
				</div>

				<div class="flex items-center justify-between glass-item px-4 py-3">
					<div class="text-sm font-medium">
						{$i18n.t('Haptic Feedback')} ({$i18n.t('Only available on Android')})
					</div>
					<Switch bind:state={hapticFeedback} />
				</div>
			</div>
			</div>
		{:else if activeSection === 'input'}
			<div
				class="space-y-3"
			>
				<div class="space-y-2">
					<div class="flex items-center justify-between glass-item px-4 py-3">
						<div class="text-sm font-medium">
							{$i18n.t('Rich Text Input for Chat')}
						</div>
						<Switch
							bind:state={richTextInput}
						/>
					</div>
					{#if richTextInput}
						<div class="flex items-center justify-between glass-item px-4 py-3">
							<div class="text-sm font-medium">
								{$i18n.t('Show Formatting Toolbar')}
							</div>
							<Switch
								bind:state={showFormattingToolbar}
							/>
						</div>
						<div class="flex items-center justify-between glass-item px-4 py-3">
							<div class="text-sm font-medium">
								{$i18n.t('Insert Prompt as Rich Text')}
							</div>
							<Switch
								bind:state={insertPromptAsRichText}
							/>
						</div>
					{/if}
					<div class="flex items-center justify-between glass-item px-4 py-3">
						<div class="text-sm font-medium">
							{$i18n.t('Paste Large Text as File')}
						</div>
						<Switch
							bind:state={largeTextAsFile}
						/>
					</div>
					<div class="flex items-center justify-between glass-item px-4 py-3">
						<div class="text-sm font-medium">
							{$i18n.t('Enter Key Behavior')}
						</div>
						<HaloSelect
							value={ctrlEnterToSend ? 'ctrl_enter' : 'enter'}
							on:change={onCtrlEnterBehaviorChange}
							options={[
								{ value: 'enter', label: $i18n.t('Enter to Send') },
								{ value: 'ctrl_enter', label: $i18n.t('Ctrl+Enter to Send') }
							]}
						/>
					</div>
				</div>

				<div class="glass-item p-4">
					<div class="flex items-start gap-3">
						<div class="shrink-0 size-9 rounded-2xl border border-sky-200/80 bg-linear-to-br from-sky-50 to-blue-100 text-sky-600 shadow-xs dark:border-sky-800/60 dark:from-sky-950/40 dark:to-blue-950/30 dark:text-sky-300 flex items-center justify-center">
							<svg
								xmlns="http://www.w3.org/2000/svg"
								viewBox="0 0 24 24"
								fill="currentColor"
								class="size-4.5"
							>
								<path
									fill-rule="evenodd"
									d="M7.5 3.75A2.25 2.25 0 0 0 5.25 6v12A2.25 2.25 0 0 0 7.5 20.25h9A2.25 2.25 0 0 0 18.75 18V8.56a2.25 2.25 0 0 0-.659-1.591l-2.56-2.56A2.25 2.25 0 0 0 13.94 3.75H7.5Zm3 4.5a.75.75 0 0 1 .75-.75h2.25a.75.75 0 0 1 0 1.5h-2.25a.75.75 0 0 1-.75-.75Zm-1.5 3a.75.75 0 0 1 .75-.75h4.5a.75.75 0 0 1 0 1.5h-4.5a.75.75 0 0 1-.75-.75Zm0 3a.75.75 0 0 1 .75-.75h4.5a.75.75 0 0 1 0 1.5h-4.5a.75.75 0 0 1-.75-.75Z"
									clip-rule="evenodd"
								/>
							</svg>
						</div>
						<div class="min-w-0 flex-1">
							<div class="flex flex-wrap items-center gap-2">
								<div class="text-sm font-medium text-gray-900 dark:text-gray-100">
									{$i18n.t('Global Default System Prompt')}
								</div>
								<span class="inline-flex items-center rounded-full border border-sky-200/80 bg-sky-50 px-2 py-0.5 text-2xs font-medium text-sky-700 dark:border-sky-800/70 dark:bg-sky-950/40 dark:text-sky-300">
									{$i18n.t('Applies to New Chats')}
								</span>
							</div>
							<p class="mt-1 text-xs leading-5 text-gray-500 dark:text-gray-400">
								{$i18n.t(
									'New chats without a custom current-chat system prompt will inherit this setting. A current chat system prompt can override it.'
								)}
							</p>
						</div>
					</div>

					<div class="mt-3">
						<Textarea
							bind:value={globalSystemPrompt}
							rows={5}
							minSize={140}
							placeholder={$i18n.t(
								'Leave empty if you do not want a global default system prompt.'
							)}
							className="w-full rounded-xl border border-gray-200/80 bg-white/80 px-3.5 py-3 text-sm leading-6 text-gray-800 outline-hidden transition-colors focus:border-sky-300/80 dark:border-gray-700/70 dark:bg-gray-900/60 dark:text-gray-200 dark:focus:border-sky-500/60"
						/>
					</div>

					<div class="mt-3 rounded-xl border border-dashed border-gray-200/90 bg-gray-50/80 px-3 py-2 text-xs leading-5 text-gray-500 dark:border-gray-700/70 dark:bg-gray-900/40 dark:text-gray-400">
						{$i18n.t(
							'This default is not copied into each chat. Chats without an override inherit it dynamically.'
						)}
					</div>
				</div>

			</div>
		{:else if activeSection === 'chat'}
			<div
				class="space-y-3"
			>
				<!-- Personal Default Model -->
				<div class="space-y-2">
					<div class="glass-item px-4 py-3">
						<div class="flex flex-wrap items-center justify-between gap-3">
							<div class="min-w-0">
								<div class="text-sm font-medium">
									{$i18n.t('Default Model')}
								</div>
								<div class="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
									{$i18n.t('Applies to this account only')}
								</div>
							</div>
							<HaloSelect
								className="w-full sm:w-60 shrink-0"
								bind:value={defaultModelId}
								searchEnabled={true}
								placeholder={$i18n.t('Select a model')}
								searchPlaceholder={$i18n.t('Search a model')}
								noResultsText={$i18n.t('No results found')}
								options={[
									{ value: '', label: $i18n.t('None') },
									...($models ?? []).map((m) => ({
										value: getModelSelectionId(m),
										label: getModelChatDisplayName(m)
									}))
								]}
							/>
						</div>
						{#if modelsLoading && ($models?.length ?? 0) === 0}
							<div class="mt-2 flex items-center gap-2 text-xs text-gray-500 dark:text-gray-400">
								<Spinner className="size-3.5" />
								<span>{$i18n.t('Loading...')}</span>
							</div>
						{:else if modelsLoadError && ($models?.length ?? 0) === 0}
							<div class="mt-2 text-xs text-amber-600 dark:text-amber-400">
								{modelsLoadError}
							</div>
						{/if}
					</div>
				</div>

				<!-- Sub-group A: Auto Generation -->
				<div class="text-sm font-medium text-gray-500 dark:text-gray-400 pl-1">
					{$i18n.t('Auto Generation')}
				</div>
				<div class="space-y-2">
					<div class="flex items-center justify-between glass-item px-4 py-3">
						<div class="flex min-w-0 items-center gap-1.5 text-sm font-medium">
							<span>{$i18n.t('Title Auto-Generation')}</span>
							<Tooltip
								content={autoGenerationRequestWarning}
								className="inline-flex shrink-0"
							>
								<button
									type="button"
									aria-label={tr(
										'查看自动生成请求频率提醒',
										'View auto-generation request rate warning'
									)}
									class="inline-flex size-4 items-center justify-center rounded-full text-gray-400 transition hover:text-gray-600 focus:outline-none focus:ring-2 focus:ring-gray-300 dark:text-gray-500 dark:hover:text-gray-300 dark:focus:ring-gray-700"
								>
									<QuestionMarkCircle className="size-3.5" strokeWidth="2" />
								</button>
							</Tooltip>
						</div>
						<Switch
							bind:state={titleAutoGenerate}
						/>
					</div>
					<div class="flex items-center justify-between glass-item px-4 py-3">
						<div class="flex min-w-0 items-center gap-1.5 text-sm font-medium">
							<span>{$i18n.t('Follow-Up Auto-Generation')}</span>
							<Tooltip
								content={autoGenerationRequestWarning}
								className="inline-flex shrink-0"
							>
								<button
									type="button"
									aria-label={tr(
										'查看自动生成请求频率提醒',
										'View auto-generation request rate warning'
									)}
									class="inline-flex size-4 items-center justify-center rounded-full text-gray-400 transition hover:text-gray-600 focus:outline-none focus:ring-2 focus:ring-gray-300 dark:text-gray-500 dark:hover:text-gray-300 dark:focus:ring-gray-700"
								>
									<QuestionMarkCircle className="size-3.5" strokeWidth="2" />
								</button>
							</Tooltip>
						</div>
						<Switch
							bind:state={autoFollowUps}
						/>
					</div>
					<!-- Only when the admin allows tag generation; otherwise the switch did nothing. -->
					{#if $config?.features?.enable_tags_generation !== false}
					<div class="flex items-center justify-between glass-item px-4 py-3">
						<div class="flex min-w-0 items-center gap-1.5 text-sm font-medium">
							<span>{$i18n.t('Chat Tags Auto-Generation')}</span>
							<Tooltip
								content={autoGenerationRequestWarning}
								className="inline-flex shrink-0"
							>
								<button
									type="button"
									aria-label={tr(
										'查看自动生成请求频率提醒',
										'View auto-generation request rate warning'
									)}
									class="inline-flex size-4 items-center justify-center rounded-full text-gray-400 transition hover:text-gray-600 focus:outline-none focus:ring-2 focus:ring-gray-300 dark:text-gray-500 dark:hover:text-gray-300 dark:focus:ring-gray-700"
								>
									<QuestionMarkCircle className="size-3.5" strokeWidth="2" />
								</button>
							</Tooltip>
						</div>
						<Switch
							bind:state={autoTags}
						/>
					</div>
					{/if}
					<div class="flex items-center justify-between glass-item px-4 py-3">
						<div class="text-sm font-medium">
							{$i18n.t('Detect Artifacts Automatically')}
						</div>
						<Switch
							bind:state={detectArtifacts}
						/>
					</div>
					<div class="flex items-center justify-between glass-item px-4 py-3">
						<div class="text-sm font-medium">
							{$i18n.t('Auto-Open SVG Preview')}
						</div>
						<Switch
							bind:state={svgPreviewAutoOpen}
						/>
					</div>
					<div class="flex items-center justify-between gap-4 glass-item px-4 py-3">
						<div class="flex min-w-0 items-center gap-1.5 text-sm font-medium">
							<label for="html-visual-artifact-mode">
								{tr('HTML-Visual Artifact 模式', 'HTML-Visual Artifact Mode')}
							</label>
							<Tooltip
								content={tr(
									'回复默认不带 HTML 卡片，需要时点回复下方的「生成 HTML 卡片」由 AGY 设计；此选择仅作客户端兼容保留，不影响这一点。Telegram 等纯文本入口始终没有卡片。',
									'Replies come without an HTML card; click "生成 HTML 卡片" under a reply to have AGY design one. This selector is kept for client compatibility only. Plain-text surfaces such as Telegram never get cards.'
								)}
							>
								<QuestionMarkCircle className="size-3.5 cursor-help text-gray-400 dark:text-gray-500" />
							</Tooltip>
						</div>
						<HaloSelect
							triggerId="html-visual-artifact-mode"
							value={htmlVisualArtifacts}
							className="w-32"
							options={[
								{ value: 'off', label: tr('关闭', 'Off') },
								{ value: 'auto', label: tr('自动', 'Auto') },
								{ value: 'force', label: tr('强制', 'Force') }
							]}
							on:change={(event) => {
								htmlVisualArtifacts = normalizeHtmlVisualMode(event.detail.value);
							}}
						/>
					</div>
					<div class="flex items-center justify-between glass-item px-4 py-3">
						<div class="flex min-w-0 items-center gap-1.5 pr-4 text-sm font-medium">
							<span>{tr('隐藏 HTML Artifact 源码', 'Hide HTML Artifact Source')}</span>
							<Tooltip
								content={tr(
									'开启后，HTML Artifact 会直接在聊天消息卡片内渲染，并隐藏 html/css/js 源码；仍可打开完整预览并导出 PNG。',
									'When enabled, HTML Artifacts render directly inside the chat message card while html/css/js source is hidden; the full preview and PNG export remain available.'
								)}
							>
								<QuestionMarkCircle className="size-3.5 cursor-help text-gray-400 dark:text-gray-500" />
							</Tooltip>
						</div>
						<Switch bind:state={hideHtmlArtifactCodeBlocks} />
					</div>
					</div>

				<!-- Sub-group B: Display & Rendering -->
				<div class="text-sm font-medium text-gray-500 dark:text-gray-400 pl-1 mt-3">
					{$i18n.t('Display')}
				</div>
				<div class="space-y-2">
					<div class="flex items-center justify-between glass-item px-4 py-3">
						<div class="text-sm font-medium">
							{$i18n.t('Always Collapse Code Blocks')}
						</div>
						<Switch
							bind:state={collapseCodeBlocks}
						/>
					</div>
					<div class="flex items-center justify-between glass-item px-4 py-3">
						<div class="text-sm font-medium">
							{$i18n.t('Collapse Historical Long Responses')}
						</div>
						<Switch
							bind:state={collapseHistoricalLongResponses}
						/>
					</div>
					<div class="flex items-center justify-between glass-item px-4 py-3">
						<div class="flex items-center gap-1.5 pr-4 text-sm font-medium">
							<span>{tr('HTML 格式输出', 'HTML format output')}</span>
							<Tooltip
								content={tr(
									'开启后，模型回复会以 HTML 格式展示；关闭后使用 Markdown。',
									'Render model replies as HTML when enabled; use Markdown when disabled.'
								)}
							>
								<QuestionMarkCircle
									className="w-4 h-4 cursor-help text-gray-400 dark:text-gray-500"
								/>
							</Tooltip>
						</div>
						<Switch
							bind:state={responseHtmlFormat}
						/>
					</div>
					<div class="flex items-center justify-between glass-item px-4 py-3">
						<div class="text-sm font-medium">
							{tr('显示正文引用标签', 'Show Inline Citations')}
						</div>
						<Switch
							bind:state={showInlineCitations}
						/>
					</div>
					<div class="flex items-center justify-between glass-item px-4 py-3">
						<div class="text-sm font-medium">
							{$i18n.t('Show Message Outline')}
						</div>
						<Switch
							bind:state={showMessageOutline}
						/>
					</div>
					<div class="flex items-center justify-between glass-item px-4 py-3">
						<div class="text-sm font-medium">
							{$i18n.t('Show Formula Quick Copy Button')}
						</div>
						<Switch
							bind:state={showFormulaQuickCopyButton}
						/>
					</div>
					<div class="flex items-center justify-between glass-item px-4 py-3">
						<div class="text-sm font-medium">
							{$i18n.t('Copy Formatted Text')}
						</div>
						<Switch
							bind:state={copyFormatted}
						/>
					</div>
					<div class="flex items-center justify-between glass-item px-4 py-3">
						<div class="text-sm font-medium">
							{$i18n.t('Expand Tool and Detail Blocks by Default')}
						</div>
						<Switch
							bind:state={expandDetails}
						/>
					</div>
					<div class="flex items-center justify-between glass-item px-4 py-3">
						<div class="text-sm font-medium">
							{$i18n.t('Render Markdown in Previews')}
						</div>
						<Switch
							bind:state={renderMarkdownInPreviews}
						/>
					</div>
					<div class="flex items-center justify-between glass-item px-4 py-3">
						<div class="text-sm font-medium">
							{$i18n.t('Display Multi-model Responses in Tabs')}
						</div>
						<Switch
							bind:state={displayMultiModelResponsesInTabs}
						/>
					</div>
					<div class="flex items-center justify-between glass-item px-4 py-3">
						<div class="text-sm font-medium">
							{$i18n.t('Scroll to bottom when switching between branches')}
						</div>
						<Switch
							bind:state={scrollOnBranchChange}
						/>
					</div>
				</div>

				<!-- Sub-group C: Interaction -->
				<div class="text-sm font-medium text-gray-500 dark:text-gray-400 pl-1 mt-3">
					{$i18n.t('Interaction')}
				</div>
				<div class="space-y-2">
					<div class="flex items-center justify-between glass-item px-4 py-3">
						<div class="text-sm font-medium">
							{$i18n.t('Enable Message Queue')}
						</div>
						<Switch
							bind:state={enableMessageQueue}
						/>
					</div>
					<div class="glass-item px-4 py-3">
						<div class="flex items-center justify-between gap-4">
							<div class="min-w-0">
								<div class="text-sm font-medium">
									{tr('新对话继承上次对话状态', 'Inherit Previous State for New Chats')}
								</div>
								<p class="mt-1 text-xs leading-5 text-gray-500 dark:text-gray-400">
									{tr(
										'开启后，点击“新对话”会沿用上一轮的模型选择、联网、图片生成、代码解释器、工具和推理设置；关闭后，新对话从默认设置开始。点击左上角 Halo WebUI 图标仍会打开完全干净的新对话。',
										'When enabled, New Chat keeps the previous model selection, web search, image generation, code interpreter, tools, and reasoning settings. Turn it off to start from defaults. The Halo WebUI logo still opens a clean fresh chat.'
									)}
								</p>
							</div>
							<Switch
								bind:state={newChatInheritsPreviousState}
							/>
						</div>
					</div>
					{#if $user?.role === 'admin' || $user?.permissions?.chat?.temporary}
						<div class="flex items-center justify-between glass-item px-4 py-3">
							<div class="text-sm font-medium">
								{$i18n.t('Temporary Chat by Default')}
							</div>
							<Switch
								bind:state={temporaryChatByDefault}
							/>
						</div>
					{/if}
					<div class="flex items-center justify-between glass-item px-4 py-3">
						<div class="text-sm font-medium">
							{$i18n.t('Auto-Copy Response to Clipboard')}
						</div>
						<Switch
							bind:state={responseAutoCopy}
						/>
					</div>
					<div class="flex items-center justify-between glass-item px-4 py-3">
						<div class="text-sm font-medium">
							{$i18n.t('Keep Follow-Up Prompts in Chat')}
						</div>
						<Switch
							bind:state={keepFollowUpPrompts}
						/>
					</div>
					<div class="flex items-center justify-between glass-item px-4 py-3">
						<div class="text-sm font-medium">
							{$i18n.t('Insert Follow-Up Prompt to Input')}
						</div>
						<Switch
							bind:state={insertFollowUpPrompt}
						/>
					</div>
					<div class="flex items-center justify-between glass-item px-4 py-3">
						<div class="text-sm font-medium">
							{$i18n.t('Regenerate Menu')}
						</div>
						<Switch
							bind:state={regenerateMenu}
						/>
					</div>
					<div class="flex items-center justify-between glass-item px-4 py-3">
						<div class="text-sm font-medium">
							{$i18n.t('Floating Quick Actions')}
						</div>
						<Switch
							bind:state={showFloatingActionButtons}
						/>
					</div>
					{#if showFloatingActionButtons}
						<div class="space-y-2">
							<div class="flex items-center justify-between gap-4">
								<div class="text-sm font-medium">
									{$i18n.t('Quick Actions')}
								</div>
								<HaloSelect
									value={floatingActionButtons === null ? 'default' : 'custom'}
									on:change={(e) => {
										setFloatingActionsMode(
											e.detail.value === 'custom' ? 'custom' : 'default'
										);
									}}
									options={[
										{ value: 'default', label: $i18n.t('Default') },
										{ value: 'custom', label: $i18n.t('Custom') }
									]}
								/>
							</div>

							{#if floatingActionButtons !== null}
								{#if floatingActionButtons.length === 0}
									<div class="text-xs text-gray-500">
										{$i18n.t('No action buttons configured yet.')}
									</div>
								{/if}
								{#each floatingActionButtons as button, buttonIdx (button.id)}
									<div
										class="rounded-lg border border-gray-200 dark:border-gray-700 p-2.5 space-y-2"
									>
										<div class="grid grid-cols-2 gap-2">
											<input
												class=""
												placeholder={$i18n.t('Button Label')}
												bind:value={button.label}
												on:change={touchFloatingActions}
											/>
											<input
												class=""
												placeholder={$i18n.t('Button ID')}
												bind:value={button.id}
												on:change={touchFloatingActions}
											/>
										</div>
										<div class="flex items-center justify-between gap-2">
											<div class="text-xs text-gray-500">
												{$i18n.t('Require user input')}
											</div>
											<Switch
												bind:state={button.input}
												on:change={touchFloatingActions}
											/>
										</div>
										<textarea
											rows="3"
											class="w-full dark:bg-gray-850 rounded-lg px-3 py-2 text-sm bg-gray-50 outline-none border border-gray-200 dark:border-gray-700"
											placeholder={$i18n.t('Button Prompt')}
											bind:value={button.prompt}
											on:change={touchFloatingActions}
										/>
										<div class="flex justify-end">
											<button
												type="button"
												class="px-2.5 py-1.5 text-xs rounded-md border border-gray-200 dark:border-gray-700 hover:bg-black/5 dark:hover:bg-white/5 transition"
												on:click={() => removeFloatingAction(button.id)}
											>
												{$i18n.t('Remove')}
											</button>
										</div>
									</div>
								{/each}
								<div class="flex justify-end">
									<button
										type="button"
										class="px-3 py-1.5 text-xs rounded-md border border-gray-200 dark:border-gray-700 hover:bg-black/5 dark:hover:bg-white/5 transition"
										on:click={addFloatingAction}
									>
										{$i18n.t('Add')}
									</button>
								</div>
							{/if}
						</div>
					{/if}
				</div>

				<!-- Sub-group C2: Archive -->
				<div class="text-sm font-medium text-gray-500 dark:text-gray-400 pl-1 mt-3">
					{tr('归档', 'Archive')}
				</div>
				<div class="space-y-2">
					<div class="glass-item px-4 py-3">
						<div class="flex items-center justify-between gap-4">
							<div class="min-w-0">
								<div class="text-sm font-medium">
									{$i18n.t('Auto-archive inactive chats')}
								</div>
								<p class="mt-1 text-xs leading-5 text-gray-500 dark:text-gray-400">
									{$i18n.t(
										'Chats with no new activity for this many days are archived (last activity, not creation date). Pinned chats are kept. Archived chats can be restored from Archived Chats at any time.'
									)}
								</p>
							</div>
							<Switch bind:state={chatAutoArchiveEnabled} />
						</div>
					</div>
					<div class="flex items-center justify-between glass-item px-4 py-3">
						<label for="chat-auto-archive-days" class="text-sm font-medium">
							{$i18n.t('Days of inactivity')}
						</label>
						<input
							id="chat-auto-archive-days"
							bind:value={chatAutoArchiveDays}
							on:change={commitArchiveDays}
							type="number"
							min="1"
							max={AUTO_ARCHIVE_MAX_DAYS}
							class="w-24 dark:bg-gray-850 rounded-lg px-3 py-2 text-sm bg-gray-50 outline-none border border-gray-200 dark:border-gray-700 text-center"
						/>
					</div>
					<div class="glass-item px-4 py-3">
						<div class="flex items-center justify-between gap-4">
							<div class="min-w-0">
								<div class="text-sm font-medium">
									{tr('归档一句话测试对话', 'Archive one-question test chats')}
								</div>
								<p class="mt-1 text-xs leading-5 text-gray-500 dark:text-gray-400">
									{tr(
										'只问过一句「你好」「你能做什么」之类、超过 1 天没有新消息的对话自动归档；置顶和已分享的不动，「恢复」同样能撤销。',
										'Chats whose only message is a greeting or "what can you do", idle for a day, are archived. Pinned and shared chats are kept; "Restore" undoes this too.'
									)}
								</p>
							</div>
							<Switch
								state={chatAutoArchiveTestChatsExplicit
									? chatAutoArchiveTestChats
									: chatAutoArchiveEnabled}
								on:change={(event) => {
									chatAutoArchiveTestChats = event.detail;
									chatAutoArchiveTestChatsExplicit = true;
								}}
							/>
						</div>
					</div>
					<div class="glass-item px-4 py-3">
						<div class="flex flex-wrap items-center justify-between gap-3">
							<div class="min-w-0">
								<div class="text-sm font-medium">{tr('手动处理', 'Manual actions')}</div>
								<p class="mt-1 text-xs leading-5 text-gray-500 dark:text-gray-400">
									{tr(
										'「立即归档」按上面的天数先统计数量，确认后才归档；「恢复」只撤销自动归档过的对话，不影响手动归档的。',
										'"Archive now" uses the days above, counts first and asks before archiving. "Restore" only brings back chats the automatic sweep archived, never manually archived ones.'
									)}
								</p>
							</div>
							<div class="flex flex-wrap gap-2">
								<button
									type="button"
									class="px-3 py-1.5 text-xs rounded-md border border-gray-200 dark:border-gray-700 hover:bg-black/5 dark:hover:bg-white/5 transition disabled:opacity-50"
									disabled={archiveInactiveBusy}
									on:click={() => {
										void previewArchiveInactive();
									}}
								>
									{$i18n.t('Archive inactive chats now')}
								</button>
								<button
									type="button"
									class="px-3 py-1.5 text-xs rounded-md border border-gray-200 dark:border-gray-700 hover:bg-black/5 dark:hover:bg-white/5 transition disabled:opacity-50"
									disabled={archiveInactiveBusy}
									on:click={() => {
										void restoreAutoArchived();
									}}
								>
									{$i18n.t('Restore auto-archived chats')}
								</button>
							</div>
						</div>
					</div>
				</div>

				<!-- Sub-group E: Images -->
				<div class="text-sm font-medium text-gray-500 dark:text-gray-400 pl-1 mt-3">
					{tr('图片', 'Images')}
				</div>
				<div class="space-y-2">
					<div class="flex items-center justify-between glass-item px-4 py-3">
						<div class="text-sm font-medium">
							{$i18n.t('Image Compression')}
						</div>
						<Switch
							bind:state={imageCompression}
						/>
					</div>
					{#if imageCompression}
						<div class="flex items-center justify-between glass-item px-4 py-3">
							<div class="text-sm font-medium">
								{$i18n.t('Image Max Compression Size')}
							</div>
		<HaloSelect
			bind:value={imageCompressionPreset}
			on:change={handleImageCompressionPresetChange}
			options={[
									{
										value: 'auto',
										label: tr(
											'自动（大照片缩到长边 2048）',
											'Auto (large photos to 2048 px)'
										)
									},
									{
										value: 'standard',
										label: tr('标准 (1920x1080)', 'Standard (1920x1080)')
									},
									{
										value: 'medium',
										label: tr('中等 (1280x720)', 'Medium (1280x720)')
									},
									{
										value: 'small',
										label: tr('小图 (800x600)', 'Small (800x600)')
									},
									{
										value: 'custom',
										label: tr('自定义', 'Custom')
									}
								]}
								className="w-64"
							/>
						</div>

						{#if imageCompressionPreset === 'custom'}
							<div class="flex items-center justify-between glass-item px-4 py-3">
								<div class="text-sm font-medium">
									{tr('自定义尺寸', 'Custom size')}
								</div>
								<div class="flex items-center gap-2">
									<input
										bind:value={imageCompressionSize.width}
										type="number"
										min="0"
										placeholder={tr('宽', 'Width')}
										class="w-24 dark:bg-gray-850 rounded-lg px-3 py-2 text-sm bg-gray-50 outline-none border border-gray-200 dark:border-gray-700 text-center"
									/>
									<span class="text-gray-500">x</span>
									<input
										bind:value={imageCompressionSize.height}
										type="number"
										min="0"
										placeholder={tr('高', 'Height')}
										class="w-24 dark:bg-gray-850 rounded-lg px-3 py-2 text-sm bg-gray-50 outline-none border border-gray-200 dark:border-gray-700 text-center"
									/>
								</div>
							</div>
						{/if}
					{/if}
				</div>
			</div>
		{/if}
	</div>
{/if}

<style>
	.halo-accent-picker {
		display: flex;
		flex-wrap: wrap;
	}

	.halo-accent-picker label {
		display: flex;
		align-items: center;
		justify-content: center;
		min-width: 40px;
		min-height: 40px;
		cursor: pointer;
	}

	.halo-accent-picker input {
		cursor: pointer;
		width: 1.75rem;
		height: 1.75rem;
		margin: 0;
	}

	.halo-accent-picker input:focus-visible {
		outline: 3px solid currentColor;
		outline-offset: 4px;
	}

	/* Keep native radio indicators and visible colour names in a forced palette. */
	@media not all and (forced-colors: active) {
		.halo-accent-picker span {
			display: none;
		}

		.halo-accent-picker input {
			appearance: none;
			border-radius: 50%;
			background: var(--swatch);
		}

		.halo-accent-picker input:checked {
			box-shadow: 0 0 0 2px var(--surface-overlay), 0 0 0 4px currentColor;
		}
	}
</style>
