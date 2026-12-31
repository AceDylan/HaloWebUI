<script lang="ts">
	import { createEventDispatcher, getContext, onDestroy, onMount, setContext, tick } from 'svelte';
	import { writable, type Writable } from 'svelte/store';

	import Markdown from './Markdown.svelte';
	import {
		artifactAutoOpenDismissedMessageId,
		artifactPreviewTarget,
		chatId,
		config,
		mobile,
		settings,
		showArtifacts,
		showControls,
		showOverview
	} from '$lib/stores';
	import FloatingButtons from '../ContentRenderer/FloatingButtons.svelte';
	import { copyToClipboard, createMessagesList } from '$lib/utils';
	import { isDarkMode } from '$lib/utils/dark-mode';
	import { keepPreviewedPage } from '$lib/utils/keep-page';
	import { toast } from 'svelte-sonner';
	import { DropdownMenu } from 'bits-ui';
	import { Copy, FileText, AppWindow, ImageDown, Image as ImageIcon, Palette } from 'lucide-svelte';
	import Dropdown from '$lib/components/common/Dropdown.svelte';
	import Tooltip from '$lib/components/common/Tooltip.svelte';
	import EllipsisHorizontal from '$lib/components/icons/EllipsisHorizontal.svelte';
	import ChevronDown from '$lib/components/icons/ChevronDown.svelte';
	import ToolCallGroup from '$lib/components/common/ToolCallGroup.svelte';
	import { extractToolCallTokens, summarizeRunActivity } from '$lib/utils/run-activity';
	import { flyAndScale } from '$lib/utils/transitions';
	import { getCitationList } from '$lib/utils/citations';
	import { decodeString, getDisplayTitle } from '$lib/utils/marked/citation-extension';
	import type { GeneratedMessageFile } from '$lib/utils/generated-file-links';
	import {
		resolveChatTransitionMode,
		type ChatTransitionMode
	} from '$lib/utils/lobehub-chat-appearance';
	import {
		hasHaloThemeVars,
		renderResponseHtmlFormat,
		resolveHaloThemeVars
	} from '$lib/utils/response-html-format';
	import { mergeAdjacentReasoningDetails } from '$lib/utils/reasoning-merge';
	import { withHtmlVisualKitStyles } from '$lib/utils/html-visual-kit';
	import {
		buildInlineHtmlArtifactPreview,
		collectHtmlArtifactCompanionImages,
		companionImagesToMarkdown,
		getHtmlArtifactSource,
		getInlineHtmlPreviewHeight,
		HTML_PREVIEW_IMAGE_ALT_MAX_CHARS,
		HTML_PREVIEW_REFERRER_POLICY,
		HTML_PREVIEW_SANDBOX,
		initialInlineHtmlPreviewSizing,
		isInlineHtmlPreviewCitationMessage,
		isInlineHtmlPreviewCopyMessage,
		isInlineHtmlPreviewImageMessage,
		nextInlineHtmlPreviewSizing,
		shouldRenderInlineHtmlArtifactOriginalText,
		type HtmlArtifactCompanionImage,
		type HtmlPreviewColorScheme
	} from '$lib/utils/html-preview';
	import {
		hasSameOriginPreviewImages,
		inlineSameOriginPreviewImages
	} from '$lib/utils/html-preview-images';
	import ImagePreview from '$lib/components/common/ImagePreview.svelte';
	import {
		captureHtmlPreviewPng,
		copyPngToClipboard,
		htmlPreviewExportErrorMessage,
		HtmlPreviewExportTimeoutError
	} from '$lib/utils/html-preview-export';
	import { ANSWER_SOURCE_CONTEXT } from '$lib/utils/artifact-previews';
	import { openNoteInHub } from '$lib/utils/hub-embed';
	import {
		createEmptySelectionThreads,
		hashSelectionThreadSource,
		resolveSelectionAnchorRange,
		serializeSelectionRange,
		sameSelectionThreadAnchor,
		type PersistedSelectionThreads,
		type SelectionThread
	} from '$lib/utils/selection-threads';

	const i18n: Writable<any> = getContext('i18n');
	const dispatch = createEventDispatcher();

	type ThreadLayout = {
		markerTop: number;
		markerLeft: number;
		cardTop: number;
		cardLeft: number;
		cardMaxWidth: number;
	};

	type PendingSelection = {
		quote: string;
		sourceMessageHash: string;
		anchor: SelectionThread['anchor'];
	};

	type SelectionThreadManager = {
		selectionThreadsStore: Writable<PersistedSelectionThreads>;
		expandedSelectionThreadId: Writable<string | null>;
		updateSelectionThreads: (
			updater:
				| PersistedSelectionThreads
				| ((current: PersistedSelectionThreads) => PersistedSelectionThreads),
			options?: { persist?: boolean; immediate?: boolean }
		) => void;
		persistSelectionThreads?: () => Promise<void>;
	};

	type VisibleBounds = {
		top: number;
		bottom: number;
	};

	type CopyPayload = {
		text: string;
		html: string;
	};
	type MessageModel = any;
	type MessageSource = Record<string, any>;
	type FloatingAction = any;
	type AddMessagesPayload = { modelId?: any; parentId?: any; messages?: any };

	export let id: string;
	export let content: string;
	export let history: any;
	export let model: MessageModel | null = null;
	export let sources: MessageSource[] | null = null;
	export let generatedFiles: GeneratedMessageFile[] = [];

	export let save = false;
	export let floatingButtons = true;
	export let actions: FloatingAction[] = [];
	export let streaming = false;
	export let isLastMessage = false;
	export let forceExpand = false;
	export let autoOpenArtifacts = true;

	export let onSourceClick = () => {};
	export let onTaskClick = () => {};

	// what the preview panel reads for this answer, for its code blocks' 「打开预览」
	setContext(ANSWER_SOURCE_CONTEXT, () => String(history?.messages?.[id]?.content ?? content ?? ''));

	export let onAddMessages: (payload: AddMessagesPayload) => void = () => {};
	export let headings: any[] = [];

	const fallbackSelectionThreadsStore = writable(createEmptySelectionThreads());
	const fallbackExpandedSelectionThreadId = writable<string | null>(null);
	const selectionThreadManager =
		getContext<SelectionThreadManager | undefined>('selectionThreadManager') ?? null;
	const selectionThreadsStore =
		selectionThreadManager?.selectionThreadsStore ?? fallbackSelectionThreadsStore;
	const expandedSelectionThreadId =
		selectionThreadManager?.expandedSelectionThreadId ?? fallbackExpandedSelectionThreadId;
	const updateSelectionThreadsState = selectionThreadManager?.updateSelectionThreads ?? (() => {});

	let contentContainerElement: HTMLElement | null = null;
	let currentTransitionMode: ChatTransitionMode = 'none';
	let renderedMessageContent = '';
	let inlineHtmlArtifactPreview: string | null = null;
	let hideInlineHtmlArtifactSource = false;
	let showInlineHtmlArtifactOriginalText = false;
	let renderInlineHtmlArtifactOriginalText = true;
	let inlineHtmlPreviewFrame: HTMLIFrameElement | null = null;
	let inlineHtmlPreviewSizing = initialInlineHtmlPreviewSizing();
	let lastInlineHtmlPreviewDocument: string | null = null;
	let lastInlineHtmlPreviewMessageId: string | null = null;
	let lastInlineHtmlPreviewMessageContent: string | null = null;
	let inlineHtmlPreviewDocument: string | null = null;
	let inlineHtmlPreviewInlineToken = 0;
	let inlineHtmlArtifactMedia: {
		before: HtmlArtifactCompanionImage[];
		after: HtmlArtifactCompanionImage[];
	} | null = null;
	let inlineHtmlArtifactSource: string | null = null;
	let copiedInlineHtmlArtifactSource = false;
	let copiedInlineHtmlArtifactSourceTimer: ReturnType<typeof setTimeout> | null = null;
	// Dark theme: the preview document gets the bounded dark adaptation unless the
	// reader asks for the author's original colours for this message.
	let inlineHtmlPreviewUseOriginalColors = false;
	let inlineHtmlPreviewColorsMessageId: string | null = null;
	let inlineHtmlPreviewColorScheme: HtmlPreviewColorScheme = 'light';
	let showInlineHtmlPreviewMenu = false;
	// "Copy as image" / "Save as image": the card as the reader sees it, as a PNG.
	let inlineHtmlImageBusy = false;
	let inlineHtmlImageBlob: Blob | null = null;
	let inlineHtmlImageUrl = '';
	let inlineHtmlImageAlt = '';
	let showInlineHtmlImage = false;
	const INLINE_HTML_PREVIEW_MENU_ITEM_CLASS =
		'flex items-center gap-3 px-3 py-2.5 text-sm rounded-xl cursor-pointer hover:bg-gray-50 dark:hover:bg-gray-800';
	let pendingSelection: PendingSelection | null = null;
	let pendingSelectionPosition: { top: number; left: number } | null = null;
	let currentMessageThreads: SelectionThread[] = [];
	let threadLayouts: Record<string, ThreadLayout> = {};
	let resizeObserver: ResizeObserver | undefined;
	let messagesContainerElement: HTMLElement | null = null;
	let syncThreadLayoutsRaf = 0;
	let hadThreadLayouts = false;
	let resolvedSourceIds: string[] = [];
	let showImagePreview = false;
	let imagePreviewSrc = '';
	let imagePreviewAlt = '';
	let lastAutoOpenedArtifactKey: string | null = null;

	const INLINE_CITATION_SELECTOR = '[data-inline-citation="true"]';

	const getVisibleBounds = (): VisibleBounds => {
		const parentRect = contentContainerElement?.getBoundingClientRect();
		const messagesRect = messagesContainerElement?.getBoundingClientRect();

		if (!parentRect) {
			return { top: 0, bottom: 0 };
		}

		if (!messagesRect) {
			return {
				top: parentRect.top,
				bottom: parentRect.bottom
			};
		}

		return {
			top: Math.max(parentRect.top, messagesRect.top),
			bottom: Math.min(parentRect.bottom, messagesRect.bottom)
		};
	};

	// The formatted-response renderer styles everything through var(--halo-rf-*) so the card
	// follows the theme. Copied HTML leaves the page, so swap those references for the colors
	// currently in effect; the light palette is the fallback when a value is missing.
	const inlineHaloThemeVars = (container: HTMLElement) => {
		const rootStyle =
			typeof getComputedStyle === 'function' ? getComputedStyle(document.documentElement) : null;
		const lookup = (name: string) => rootStyle?.getPropertyValue(`--halo-rf-${name}`) ?? null;

		container.querySelectorAll<HTMLElement>('[style]').forEach((node) => {
			const style = node.getAttribute('style') ?? '';
			if (hasHaloThemeVars(style)) {
				node.setAttribute('style', resolveHaloThemeVars(style, lookup));
			}
		});
	};

	const normalizeCopyFragment = (container: HTMLElement) => {
		container.querySelectorAll(INLINE_CITATION_SELECTOR).forEach((node) => node.remove());
		inlineHaloThemeVars(container);

		container.querySelectorAll('pre[data-halo-code="true"]').forEach((pre) => {
			(pre as HTMLElement).style.whiteSpace = 'pre-wrap';
			(pre as HTMLElement).style.wordWrap = 'break-word';
		});

		container.querySelectorAll('table').forEach((table) => {
			table.style.borderCollapse = 'collapse';
			table.style.width = 'auto';
			table.style.tableLayout = 'auto';
		});

		container.querySelectorAll('th').forEach((th) => {
			th.style.whiteSpace = 'nowrap';
			th.style.padding = '4px 8px';
		});
	};

	const getPlainTextFromFragment = (container: HTMLElement): string => {
		const measurementHost = document.createElement('div');
		measurementHost.style.position = 'fixed';
		measurementHost.style.left = '-99999px';
		measurementHost.style.top = '0';
		measurementHost.style.opacity = '0';
		measurementHost.style.pointerEvents = 'none';
		measurementHost.style.width = '960px';
		measurementHost.appendChild(container);
		document.body.appendChild(measurementHost);

		const text = (measurementHost.innerText || measurementHost.textContent || '')
			.replace(/\u00a0/g, ' ')
			.trim();

		measurementHost.remove();
		return text;
	};

	const buildCopyPayloadFromClone = (clone: Node | DocumentFragment | null): CopyPayload | null => {
		if (!clone) {
			return null;
		}

		const container = document.createElement('div');
		container.appendChild(clone);
		normalizeCopyFragment(container);

		const text = getPlainTextFromFragment(container.cloneNode(true) as HTMLElement);
		const html = container.innerHTML.trim();

		if (text === '' && html === '') {
			return null;
		}

		return {
			text,
			html
		};
	};

	export function getCopyPayload(): CopyPayload | null {
		if (!contentContainerElement) {
			return null;
		}

		const fragment = document.createDocumentFragment();
		Array.from(contentContainerElement.childNodes).forEach((node) => {
			fragment.appendChild(node.cloneNode(true));
		});

		return buildCopyPayloadFromClone(fragment);
	}

	export function getSelectionCopyPayload(selection: Selection | null = window.getSelection()) {
		if (
			!contentContainerElement ||
			!selection ||
			selection.rangeCount === 0 ||
			selection.toString().trim() === ''
		) {
			return null;
		}

		const range = selection.getRangeAt(0);
		const selectionTouchesThisMessage =
			contentContainerElement.contains(range.commonAncestorContainer) ||
			contentContainerElement.contains(range.startContainer) ||
			contentContainerElement.contains(range.endContainer);

		if (!selectionTouchesThisMessage) {
			return null;
		}

		return buildCopyPayloadFromClone(range.cloneContents());
	}

	const handleContentCopy = (event: ClipboardEvent) => {
		const payload = getSelectionCopyPayload(window.getSelection());
		if (!payload || !event.clipboardData) {
			return;
		}

		event.preventDefault();
		event.clipboardData.setData('text/plain', payload.text);
		event.clipboardData.setData('text/html', payload.html);
	};

	const handleHaloCopyClick = (event: MouseEvent) => {
		const target = event.target as HTMLElement | null;
		const trigger = target?.closest?.('[data-halo-copy-id]') as HTMLElement | null;
		if (!trigger || !contentContainerElement?.contains(trigger)) {
			return;
		}

		const targetId = trigger.getAttribute('data-halo-copy-id');
		if (!targetId) {
			return;
		}

		const pre = contentContainerElement.querySelector<HTMLElement>(`#${CSS.escape(targetId)}`);
		const code = pre?.textContent ?? '';
		if (!code) {
			return;
		}

		event.preventDefault();
		event.stopPropagation();

		// halo.css draws the icon from this attribute (a check plus the label) while it is set.
		const flashSuccess = () => {
			trigger.setAttribute('data-halo-copied', $i18n.t('Copied'));
			setTimeout(() => trigger.removeAttribute('data-halo-copied'), 1400);
		};

		void copyToClipboard(code).then((ok) => {
			if (ok) flashSuccess();
			else toast.error($i18n.t('Failed to copy'));
		});
	};

	const handleHaloImagePreviewClick = (event: MouseEvent) => {
		const target = event.target as HTMLElement | null;
		const image = target?.closest?.(
			'img[data-halo-image-preview="true"]'
		) as HTMLImageElement | null;
		if (!image || !contentContainerElement?.contains(image)) {
			return;
		}

		const src = image.currentSrc || image.src || image.getAttribute('src') || '';
		if (!src) {
			return;
		}

		event.preventDefault();
		event.stopPropagation();

		imagePreviewSrc = src;
		imagePreviewAlt = image.getAttribute('alt') ?? '';
		showImagePreview = true;
	};

	// A note link of a formatted reply (response-html-format.ts): framed by the
	// Hub, a plain click opens the note in the Hub's 笔记 tab instead of a new tab.
	const handleHubNoteClick = (event: MouseEvent) => {
		if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
			return;
		}
		const link = (event.target as HTMLElement | null)?.closest?.('a[data-hub-note]');
		if (!link || !contentContainerElement?.contains(link)) {
			return;
		}
		if (openNoteInHub(link.getAttribute('data-hub-note') ?? '', $config?.hub_origin)) {
			event.preventDefault();
		}
	};

	const handleMessageContentClick = (event: MouseEvent) => {
		handleHubNoteClick(event);
		if (event.defaultPrevented) {
			return;
		}

		handleHaloCopyClick(event);

		if (event.defaultPrevented) {
			return;
		}

		handleHaloImagePreviewClick(event);
	};

	const resetThreadLayoutsIfIdle = () => {
		if (!hadThreadLayouts && Object.keys(threadLayouts).length === 0) {
			return;
		}

		if (syncThreadLayoutsRaf) {
			cancelAnimationFrame(syncThreadLayoutsRaf);
			syncThreadLayoutsRaf = 0;
		}

		threadLayouts = {};
		hadThreadLayouts = false;
		clearSelectionHighlights();
	};

	const scheduleThreadLayoutSync = () => {
		if (currentMessageThreads.length === 0) {
			resetThreadLayoutsIfIdle();
			return;
		}

		if (syncThreadLayoutsRaf) {
			cancelAnimationFrame(syncThreadLayoutsRaf);
		}

		syncThreadLayoutsRaf = window.requestAnimationFrame(() => {
			syncThreadLayoutsRaf = 0;
			void syncThreadLayouts();
		});
	};

	// Long content truncation
	const MAX_CONTENT_HEIGHT = 2000;
	const MESSAGE_OUTLINE_SCROLL_OFFSET = 24;
	let isExpanded = false;
	let needsTruncation = false;
	let shouldCollapseHistoricalLongResponses = false;

	$: shouldCollapseHistoricalLongResponses =
		!forceExpand && !isLastMessage && ($settings?.collapseHistoricalLongResponses ?? true);

	$: currentMessageThreads = (($selectionThreadsStore.items ?? []) as SelectionThread[])
		.filter((thread) => thread.sourceMessageId === id)
		.sort((left, right) => left.createdAt - right.createdAt);

	function checkTruncation() {
		if (!contentContainerElement) return;
		if (streaming || isExpanded || !shouldCollapseHistoricalLongResponses) {
			needsTruncation = false;
			return;
		}
		needsTruncation = contentContainerElement.scrollHeight > MAX_CONTENT_HEIGHT;
	}

	$: if (contentContainerElement) {
		isLastMessage;
		shouldCollapseHistoricalLongResponses;

		if (streaming) {
			needsTruncation = false;
		} else {
			tick().then(checkTruncation);
		}
	}

	$: currentTransitionMode = resolveChatTransitionMode($settings);
	// Collapse reasoning blocks fragmented by providers that echo thinking into
	// the answer stream, so both the HTML and Markdown renderers see one block.
	$: normalizedContent = mergeAdjacentReasoningDetails(content || '');
	$: inlineHtmlPreviewLabels = {
		copy: $i18n.t('Copy'),
		copied: $i18n.t('Copied'),
		zoom: $i18n.t('Click to enlarge')
	};
	$: if (id !== inlineHtmlPreviewColorsMessageId) {
		inlineHtmlPreviewColorsMessageId = id;
		inlineHtmlPreviewUseOriginalColors = false;
	}
	$: inlineHtmlPreviewColorScheme =
		$isDarkMode && !inlineHtmlPreviewUseOriginalColors ? 'dark' : 'light';
	// Labels for the [n] markers an HTML answer writes as plain text; none when
	// the answer has no citable source, which leaves the frame without the
	// citation bridge.
	$: inlineHtmlPreviewCitations = resolvedSourceIds.every((title) => title === 'N/A')
		? []
		: resolvedSourceIds.map((title) =>
				title === 'N/A' ? '' : getDisplayTitle(decodeString(title), 60, 30, 20)
			);
	$: inlineHtmlArtifactPreview = buildInlineHtmlArtifactPreview(normalizedContent, {
		enabled: $settings?.detectArtifacts ?? true,
		streaming,
		labels: inlineHtmlPreviewLabels,
		colorScheme: inlineHtmlPreviewColorScheme,
		citations: inlineHtmlPreviewCitations
	});
	$: inlineHtmlArtifactSource = inlineHtmlArtifactPreview
		? getHtmlArtifactSource(normalizedContent)
		: null;
	// Preview mode shows the HTML only. Images that sit in the hidden Markdown
	// but not in the HTML (a generated picture before the write-up) are the one
	// thing carried over; text and code stay behind "Show original text".
	$: inlineHtmlArtifactMedia =
		inlineHtmlArtifactPreview && !showInlineHtmlArtifactOriginalText
			? collectHtmlArtifactCompanionImages(normalizedContent)
			: null;
	$: void syncInlineHtmlPreviewDocument(inlineHtmlArtifactPreview);
	$: hideInlineHtmlArtifactSource =
		Boolean(inlineHtmlArtifactPreview) && ($settings?.hideHtmlArtifactCodeBlocks ?? true);
	$: if (
		inlineHtmlArtifactPreview !== lastInlineHtmlPreviewDocument ||
		(Boolean(inlineHtmlArtifactPreview) &&
			(id !== lastInlineHtmlPreviewMessageId ||
				normalizedContent !== lastInlineHtmlPreviewMessageContent))
	) {
		const messageChanged =
			!inlineHtmlArtifactPreview ||
			id !== lastInlineHtmlPreviewMessageId ||
			normalizedContent !== lastInlineHtmlPreviewMessageContent;
		lastInlineHtmlPreviewDocument = inlineHtmlArtifactPreview;
		lastInlineHtmlPreviewMessageId = inlineHtmlArtifactPreview ? id : null;
		lastInlineHtmlPreviewMessageContent = inlineHtmlArtifactPreview ? normalizedContent : null;
		inlineHtmlPreviewSizing = initialInlineHtmlPreviewSizing();
		if (messageChanged) {
			showInlineHtmlArtifactOriginalText = false;
		}
	}
	// The visual card replaces the reply text, and with it the tool transcript:
	// say above it what the run did ("20 步 · 终端 8 · 1 分 37 秒 · 1 个失败"),
	// expandable into the full list.
	$: runToolTokens = inlineHtmlArtifactPreview ? extractToolCallTokens(normalizedContent) : [];
	$: runMessage = history?.messages?.[id] ?? null;
	$: runDurationSeconds =
		runMessage?.completedAt && runMessage?.timestamp
			? Number(runMessage.completedAt) - Number(runMessage.timestamp)
			: null;
	$: runActivitySummary =
		runToolTokens.length > 0 ? summarizeRunActivity(runToolTokens, runDurationSeconds) : '';
	let showRunActivity = false;
	// With a summary (or on a phone, where the corner button covered the
	// card's title) the preview options sit in a row above the card.
	$: inlineHtmlToolbarRow = Boolean(runActivitySummary) || $mobile;

	$: renderInlineHtmlArtifactOriginalText = shouldRenderInlineHtmlArtifactOriginalText(
		inlineHtmlArtifactPreview,
		showInlineHtmlArtifactOriginalText
	);
	// Reset through a function: assigning `headings` inside this block would make
	// every bind:headings update from Markdown invalidate all of the block's
	// inputs ($settings, sources, the preview) and re-render the answer again.
	const resetOriginalTextState = () => {
		headings = [];
		threadLayouts = {};
		clearSelectionHighlights();
	};
	$: if (!renderInlineHtmlArtifactOriginalText) {
		resetOriginalTextState();
	}
	$: renderedMessageContent =
		!inlineHtmlArtifactPreview && !streaming && ($settings?.responseHtmlFormat ?? false)
			? renderResponseHtmlFormat(normalizedContent, {
					vaultRoot: $config?.hub_vault_root,
					hubOrigin: $config?.hub_origin
				}) || normalizedContent
			: normalizedContent;

	const syncInlineHtmlPreviewDocument = async (document: string | null) => {
		const token = ++inlineHtmlPreviewInlineToken;
		if (!document || !hasSameOriginPreviewImages(document)) {
			inlineHtmlPreviewDocument = document;
			return;
		}
		// Same-origin uploads cannot load inside the opaque sandbox; the parent
		// fetches them and hands the frame data: URLs. The frame keeps its last
		// document until the rewritten one is ready instead of flashing broken
		// images.
		const inlined = await inlineSameOriginPreviewImages(document);
		if (token !== inlineHtmlPreviewInlineToken) {
			return;
		}
		inlineHtmlPreviewDocument = inlined;
	};

	const copyInlineHtmlArtifactSource = async () => {
		if (!inlineHtmlArtifactSource) {
			return;
		}
		if (!(await copyToClipboard(withHtmlVisualKitStyles(inlineHtmlArtifactSource)))) {
			toast.error($i18n.t('Failed to copy'));
			return;
		}
		toast.success($i18n.t('Copied'));
		copiedInlineHtmlArtifactSource = true;
		if (copiedInlineHtmlArtifactSourceTimer) {
			clearTimeout(copiedInlineHtmlArtifactSourceTimer);
		}
		copiedInlineHtmlArtifactSourceTimer = setTimeout(() => {
			copiedInlineHtmlArtifactSource = false;
			copiedInlineHtmlArtifactSourceTimer = null;
		}, 1600);
	};

	const inlineHtmlImageName = () => {
		const source = inlineHtmlArtifactSource ?? '';
		const heading =
			source.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1] ??
			source.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1] ??
			'';
		const text = new DOMParser().parseFromString(heading, 'text/html').body.textContent ?? '';
		return text.replace(/\s+/g, ' ').trim() || 'HTML';
	};

	const showInlineHtmlImageError = (error: unknown) => {
		toast.error(
			error instanceof HtmlPreviewExportTimeoutError
				? $i18n.t('PNG export timed out')
				: htmlPreviewExportErrorMessage(error) || $i18n.t('Failed to export PNG')
		);
	};

	const setInlineHtmlImage = (blob: Blob) => {
		if (inlineHtmlImageUrl) URL.revokeObjectURL(inlineHtmlImageUrl);
		inlineHtmlImageBlob = blob;
		inlineHtmlImageUrl = URL.createObjectURL(blob);
		inlineHtmlImageAlt = inlineHtmlImageName();
	};

	const captureInlineHtmlImage = async () => {
		if (!inlineHtmlPreviewFrame) {
			throw new Error($i18n.t('No HTML preview is available to export.'));
		}
		const pending = toast.loading($i18n.t('Generating image...'));
		try {
			const blob = await captureHtmlPreviewPng(inlineHtmlPreviewFrame, { keepTheme: true });
			setInlineHtmlImage(blob);
			return blob;
		} finally {
			toast.dismiss(pending);
		}
	};

	const copyInlineHtmlImageBlob = (png: Promise<Blob>) =>
		copyPngToClipboard(png).then(() => {
			toast.success($i18n.t('Copied image'));
		});

	// Must stay synchronous up to copyPngToClipboard: the clipboard write has to
	// start inside the click (see copyPngToClipboard).
	const copyInlineHtmlAsImage = () => {
		if (inlineHtmlImageBusy) return;
		inlineHtmlImageBusy = true;
		const png = captureInlineHtmlImage();
		const copied = copyInlineHtmlImageBlob(png);
		void png
			.then(
				() =>
					copied.catch(() => {
						// No image clipboard here (or permission refused): show the picture,
						// which can still be downloaded or long-pressed.
						toast.info($i18n.t('Copying images is not supported here; showing the image instead'));
						showInlineHtmlImage = true;
					}),
				(error) => {
					copied.catch(() => undefined);
					showInlineHtmlImageError(error);
				}
			)
			.finally(() => {
				inlineHtmlImageBusy = false;
			});
	};

	const openInlineHtmlAsImage = async () => {
		if (inlineHtmlImageBusy) return;
		inlineHtmlImageBusy = true;
		try {
			await captureInlineHtmlImage();
			showInlineHtmlImage = true;
		} catch (error) {
			showInlineHtmlImageError(error);
		} finally {
			inlineHtmlImageBusy = false;
		}
	};

	$: inlineHtmlImageActions = inlineHtmlImageBlob
		? [
				{
					id: 'copy-image',
					label: $i18n.t('Copy image'),
					run: () => {
						if (!inlineHtmlImageBlob) return;
						copyInlineHtmlImageBlob(Promise.resolve(inlineHtmlImageBlob)).catch((error) =>
							toast.error(htmlPreviewExportErrorMessage(error) || $i18n.t('Failed to copy image'))
						);
					}
				}
			]
		: [];

	const handleInlineHtmlPreviewMessage = (event: MessageEvent) => {
		if (!inlineHtmlPreviewFrame || event.source !== inlineHtmlPreviewFrame.contentWindow) {
			return;
		}

		if (isInlineHtmlPreviewCopyMessage(event.data)) {
			void copyToClipboard(event.data.text).then((ok) => {
				if (ok) toast.success($i18n.t('Copied'));
				else toast.error($i18n.t('Failed to copy'));
			});
			return;
		}

		if (isInlineHtmlPreviewCitationMessage(event.data)) {
			onSourceClick(id, event.data.index);
			return;
		}

		if (isInlineHtmlPreviewImageMessage(event.data)) {
			imagePreviewSrc = event.data.src;
			imagePreviewAlt = String(event.data.alt ?? '').slice(0, HTML_PREVIEW_IMAGE_ALT_MAX_CHARS);
			showImagePreview = true;
			return;
		}

		const nextSizing = nextInlineHtmlPreviewSizing(
			inlineHtmlPreviewSizing,
			getInlineHtmlPreviewHeight(event.data)
		);
		if (nextSizing !== inlineHtmlPreviewSizing) {
			inlineHtmlPreviewSizing = nextSizing;
			// The card now grows with its document, so whether this reply needs
			// the "Show more" fold is only known once the frame has reported.
			void tick().then(checkTruncation);
		}
	};

	const highlightHeading = (headingElement: HTMLElement) => {
		headingElement.classList.remove('message-outline-anchor-target');
		void headingElement.offsetWidth;
		headingElement.classList.add('message-outline-anchor-target');
		headingElement.addEventListener(
			'animationend',
			() => {
				headingElement.classList.remove('message-outline-anchor-target');
			},
			{ once: true }
		);
	};

	const clearPendingSelection = () => {
		pendingSelection = null;
		pendingSelectionPosition = null;
	};

	const isEventInsideFloatingOverlay = (event: MouseEvent) => {
		const overlayId = `floating-buttons-${id}`;
		return event
			.composedPath()
			.some((node) => node instanceof HTMLElement && node.id === overlayId);
	};

	const updateMessageThreads = (
		updater: (threads: SelectionThread[]) => SelectionThread[],
		options?: { persist?: boolean; immediate?: boolean }
	) => {
		updateSelectionThreadsState((currentState) => {
			const otherThreads = currentState.items.filter((thread) => thread.sourceMessageId !== id);
			const messageThreads = currentState.items.filter((thread) => thread.sourceMessageId === id);

			return {
				version: 1,
				items: [...otherThreads, ...updater(messageThreads)].sort(
					(left, right) => left.createdAt - right.createdAt
				)
			};
		}, options);
	};

	// One label per citation, in the order [1], [2], ... refer to (the list the
	// sources button opens), so a chip always opens the source it names.
	const resolveSourceIds = (sourceList: MessageSource[] | null): string[] =>
		getCitationList(sourceList).map(({ title }) =>
			model?.info?.meta?.capabilities?.citations == false ? 'N/A' : title
		);

	$: resolvedSourceIds = resolveSourceIds(sources);

	const handleFloatingAdd = ({ modelId, parentId, messages }: AddMessagesPayload = {}) => {
		onAddMessages({ modelId, parentId, messages });
	};

	const computeToolbarPosition = (rect: DOMRect, parentRect: DOMRect) => {
		const toolbarWidth = 220;
		const visibleBounds = getVisibleBounds();
		// touch: clear of the selection's handles below it and of the system's own menu above it
		const [below, above] = selectsByTouch ? [28, 100] : [8, 44];
		const preferredTop = rect.bottom - parentRect.top + below;
		const fallbackTop = Math.max(0, rect.top - parentRect.top - above);
		const nextTop =
			rect.bottom + below + 36 > visibleBounds.bottom &&
			rect.top - above - 8 >= visibleBounds.top
				? fallbackTop
				: preferredTop;
		const left = Math.max(
			0,
			Math.min(rect.left - parentRect.left, Math.max(parentRect.width - toolbarWidth, 0))
		);

		return {
			top: Math.max(0, nextTop),
			left
		};
	};

	const computeThreadLayout = (rect: DOMRect, parentRect: DOMRect): ThreadLayout => {
		const markerWidth = 48;
		const cardMaxWidth = Math.min(parentRect.width, 384);
		const markerLeft = Math.max(
			0,
			Math.min(rect.right - parentRect.left + 8, Math.max(parentRect.width - markerWidth, 0))
		);
		const markerTop = Math.max(0, rect.bottom - parentRect.top - 10);
		const cardLeft = Math.max(
			0,
			Math.min(rect.left - parentRect.left, Math.max(parentRect.width - cardMaxWidth, 0))
		);
		const visibleBounds = getVisibleBounds();
		const estimatedCardHeight = 360;
		const belowTop = rect.bottom - parentRect.top + 12;
		const aboveTop = rect.top - parentRect.top - estimatedCardHeight - 12;
		const spaceBelow = visibleBounds.bottom - rect.bottom;
		const spaceAbove = rect.top - visibleBounds.top;
		const cardTop =
			spaceBelow < estimatedCardHeight + 16 && spaceAbove > spaceBelow
				? Math.max(0, aboveTop)
				: Math.max(0, belowTop);

		return {
			markerTop,
			markerLeft,
			cardTop,
			cardLeft,
			cardMaxWidth
		};
	};

	const clearSelectionHighlights = () => {
		try {
			if ('highlights' in CSS) {
				(CSS as any).highlights.delete('selection-thread');
				(CSS as any).highlights.delete('selection-thread-active');
			}
		} catch {
			// Graceful degradation
		}
	};

	const applySelectionHighlights = (regularRanges: Range[], activeRanges: Range[]) => {
		try {
			if (!('highlights' in CSS)) {
				return;
			}

			if (regularRanges.length > 0) {
				const regularHighlight = new (window as any).Highlight();
				regularRanges.forEach((range) => regularHighlight.add(range));
				(CSS as any).highlights.set('selection-thread', regularHighlight);
			} else {
				(CSS as any).highlights.delete('selection-thread');
			}

			if (activeRanges.length > 0) {
				const activeHighlight = new (window as any).Highlight();
				activeRanges.forEach((range) => activeHighlight.add(range));
				(CSS as any).highlights.set('selection-thread-active', activeHighlight);
			} else {
				(CSS as any).highlights.delete('selection-thread-active');
			}
		} catch {
			// Graceful degradation
		}
	};

	const syncThreadLayouts = async () => {
		// When the original text is hidden (artifact-only mode) the anchor text
		// is not in the DOM, so resolving selection-thread anchors would fail and
		// syncThreadLayouts would treat existing threads as invalid and delete
		// them. Defer layout/validation until the original text is shown again.
		if (!renderInlineHtmlArtifactOriginalText) {
			return;
		}

		if (!contentContainerElement) {
			threadLayouts = {};
			if (hadThreadLayouts) {
				clearSelectionHighlights();
			}
			hadThreadLayouts = false;
			return;
		}

		if (currentMessageThreads.length === 0) {
			resetThreadLayoutsIfIdle();
			return;
		}

		await tick();
		messagesContainerElement = document.getElementById('messages-container');

		const parentRect = contentContainerElement.getBoundingClientRect();
		const currentMessageHash = hashSelectionThreadSource(contentContainerElement.textContent ?? '');
		const nextLayouts: Record<string, ThreadLayout> = {};
		const regularRanges: Range[] = [];
		const activeRanges: Range[] = [];
		const invalidThreadIds: string[] = [];

		for (const thread of currentMessageThreads) {
			const range = resolveSelectionAnchorRange(contentContainerElement, thread.anchor, {
				preferOffsets: thread.sourceMessageHash === currentMessageHash
			});
			if (!range) {
				invalidThreadIds.push(thread.id);
				continue;
			}

			const rect = range.getBoundingClientRect();
			nextLayouts[thread.id] = computeThreadLayout(rect, parentRect);

			if (thread.id === $expandedSelectionThreadId) {
				activeRanges.push(range);
			} else {
				regularRanges.push(range);
			}
		}

		threadLayouts = nextLayouts;
		hadThreadLayouts = true;
		applySelectionHighlights(regularRanges, activeRanges);

		if (invalidThreadIds.length > 0) {
			updateMessageThreads(
				(threads) => threads.filter((thread) => !invalidThreadIds.includes(thread.id)),
				{ immediate: true }
			);
			if (invalidThreadIds.includes($expandedSelectionThreadId ?? '')) {
				expandedSelectionThreadId.set(null);
			}
		}
	};

	$: if (contentContainerElement) {
		currentMessageThreads;
		$expandedSelectionThreadId;
		renderInlineHtmlArtifactOriginalText;
		scheduleThreadLayoutSync();
	}

	export async function scrollToHeading(headingId: string) {
		if (needsTruncation && !isExpanded) {
			isExpanded = true;
			await tick();
		}

		await tick();

		const headingElement = contentContainerElement?.querySelector?.(
			`[id="${headingId}"]`
		) as HTMLElement | null;
		const messagesContainer = document.getElementById('messages-container');

		if (!headingElement || !messagesContainer) {
			return;
		}

		const containerRect = messagesContainer.getBoundingClientRect();
		const headingRect = headingElement.getBoundingClientRect();
		const nextTop =
			messagesContainer.scrollTop +
			(headingRect.top - containerRect.top) -
			MESSAGE_OUTLINE_SCROLL_OFFSET;

		messagesContainer.scrollTo({
			top: Math.max(0, nextTop),
			behavior: 'smooth'
		});

		highlightHeading(headingElement);
	}

	const expandExistingThread = (threadId: string) => {
		clearPendingSelection();
		expandedSelectionThreadId.set(threadId);
		window.getSelection()?.removeAllRanges();
		scheduleThreadLayoutSync();
	};

	const minimizeExpandedThread = () => {
		if ($expandedSelectionThreadId) {
			expandedSelectionThreadId.set(null);
			scheduleThreadLayoutSync();
		}
	};

	const handleSelectionWithinMessage = () => {
		if (!contentContainerElement) {
			return;
		}

		const selection = window.getSelection();
		if (!selection || selection.rangeCount === 0 || selection.toString().trim() === '') {
			clearPendingSelection();
			return;
		}

		const range = selection.getRangeAt(0);
		if (!contentContainerElement.contains(range.commonAncestorContainer)) {
			clearPendingSelection();
			return;
		}

		const anchor = serializeSelectionRange(contentContainerElement, range);
		if (!anchor) {
			clearPendingSelection();
			return;
		}

		const match = currentMessageThreads.find((thread) =>
			sameSelectionThreadAnchor(thread.anchor, anchor)
		);
		const rect = range.getBoundingClientRect();
		const parentRect = contentContainerElement.getBoundingClientRect();
		const sourceMessageHash = hashSelectionThreadSource(contentContainerElement.textContent ?? '');

		if (match) {
			expandExistingThread(match.id);
			return;
		}

		minimizeExpandedThread();
		pendingSelection = {
			quote: anchor.exact,
			sourceMessageHash,
			anchor
		};
		pendingSelectionPosition = computeToolbarPosition(rect, parentRect);
		scheduleThreadLayoutSync();
	};

	const handleDocumentMouseUp = (event: MouseEvent) => {
		const clickedInsideFloatingOverlay = isEventInsideFloatingOverlay(event);

		setTimeout(() => {
			if (clickedInsideFloatingOverlay) {
				return;
			}

			const selection = window.getSelection();
			const hasSelection = Boolean(
				selection && selection.rangeCount > 0 && selection.toString().trim() !== ''
			);
			const selectionRange = hasSelection && selection ? selection.getRangeAt(0) : null;
			const selectionTouchesThisMessage = Boolean(
				selectionRange &&
					contentContainerElement &&
					(contentContainerElement.contains(selectionRange.commonAncestorContainer) ||
						contentContainerElement.contains(selectionRange.startContainer) ||
						contentContainerElement.contains(selectionRange.endContainer))
			);
			const expandedThread = currentMessageThreads.find(
				(thread) => thread.id === $expandedSelectionThreadId
			);

			if (selectionTouchesThisMessage) {
				handleSelectionWithinMessage();
				return;
			}

			clearPendingSelection();

			if (!expandedThread) {
				return;
			}

			if (hasSelection) {
				return;
			}

			if (!expandedThread.pinned) {
				minimizeExpandedThread();
			}
		}, 0);
	};

	// A long press selects without a mouseup, and its handles go on moving the selection.
	let selectsByTouch = false;
	let touchSelectionTimer: ReturnType<typeof setTimeout> | undefined;
	const handleTouchSelectionChange = () => {
		clearTimeout(touchSelectionTimer);
		touchSelectionTimer = setTimeout(() => {
			const selection = window.getSelection();
			if (
				selection?.rangeCount &&
				selection.toString().trim() !== '' &&
				contentContainerElement?.contains(selection.getRangeAt(0).commonAncestorContainer)
			) {
				handleSelectionWithinMessage();
			}
		}, 300);
	};

	const keydownHandler = (event: KeyboardEvent) => {
		if (event.key !== 'Escape') {
			return;
		}

		clearPendingSelection();
		minimizeExpandedThread();
	};

	onMount(() => {
		messagesContainerElement = document.getElementById('messages-container');
		window.addEventListener('message', handleInlineHtmlPreviewMessage);

		if (floatingButtons) {
			document.addEventListener('mouseup', handleDocumentMouseUp);
			selectsByTouch = window.matchMedia?.('(pointer: coarse)')?.matches ?? false;
			if (selectsByTouch) document.addEventListener('selectionchange', handleTouchSelectionChange);
			document.addEventListener('keydown', keydownHandler);
			messagesContainerElement?.addEventListener('scroll', scheduleThreadLayoutSync, {
				passive: true
			});
			window.addEventListener('resize', scheduleThreadLayoutSync, { passive: true });
		}

		if (contentContainerElement) {
			resizeObserver = new ResizeObserver(() => {
				checkTruncation();
				scheduleThreadLayoutSync();
			});
			resizeObserver.observe(contentContainerElement);
		}

		scheduleThreadLayoutSync();
	});

	onDestroy(() => {
		window.removeEventListener('message', handleInlineHtmlPreviewMessage);
		if (inlineHtmlImageUrl) URL.revokeObjectURL(inlineHtmlImageUrl);
		if (copiedInlineHtmlArtifactSourceTimer) {
			clearTimeout(copiedInlineHtmlArtifactSourceTimer);
		}
		if (floatingButtons) {
			document.removeEventListener('mouseup', handleDocumentMouseUp);
			document.removeEventListener('selectionchange', handleTouchSelectionChange);
			clearTimeout(touchSelectionTimer);
			document.removeEventListener('keydown', keydownHandler);
			messagesContainerElement?.removeEventListener('scroll', scheduleThreadLayoutSync);
			window.removeEventListener('resize', scheduleThreadLayoutSync);
		}
		resizeObserver?.disconnect();
		if (syncThreadLayoutsRaf) {
			cancelAnimationFrame(syncThreadLayoutsRaf);
			syncThreadLayoutsRaf = 0;
		}
		clearSelectionHighlights();
	});
</script>

<div class="relative overflow-visible">
	<!-- svelte-ignore a11y-click-events-have-key-events -->
	<!-- svelte-ignore a11y-no-static-element-interactions -->
	<div
		bind:this={contentContainerElement}
		data-inline-citations-hidden={($settings?.showInlineCitations ?? true) ? undefined : 'true'}
		class="relative message-selection-surface"
		on:copy={handleContentCopy}
		on:click={handleMessageContentClick}
		style={needsTruncation && !isExpanded
			? `max-height: ${MAX_CONTENT_HEIGHT}px; overflow: hidden;`
			: ''}
	>
		{#if renderInlineHtmlArtifactOriginalText}
			<Markdown
				bind:headings
				{id}
				content={renderedMessageContent}
				{model}
				{save}
				{streaming}
				hideHtmlArtifactSource={hideInlineHtmlArtifactSource}
				{generatedFiles}
				transitionMode={currentTransitionMode}
				sourceIds={resolvedSourceIds}
				{onSourceClick}
				{onTaskClick}
				on:update={(e) => {
					dispatch('update', e.detail);
				}}
				on:code={(e) => {
					const { lang, code } = e.detail;
					const normalizedLang = String(lang ?? '')
						.trim()
						.toLowerCase()
						.split(/\s+/, 1)[0];
					const isSvgCode =
						normalizedLang === 'svg' || (normalizedLang === 'xml' && code.includes('<svg'));
					const isHtmlArtifact = normalizedLang === 'html';
					const shouldAutoOpenSvgPreview =
						$settings?.svgPreviewAutoOpen ?? $settings?.detectArtifacts ?? true;
					const autoOpenDismissed = $artifactAutoOpenDismissedMessageId === id;
					const artifactType = isSvgCode ? 'svg' : isHtmlArtifact ? 'iframe' : null;
					const autoOpenKey = artifactType ? `${id}:${artifactType}:${content}` : null;

					if (
						autoOpenArtifacts &&
						!streaming &&
						$chatId &&
						!autoOpenDismissed &&
						autoOpenKey !== lastAutoOpenedArtifactKey &&
						((($settings?.detectArtifacts ?? true) &&
							isHtmlArtifact &&
							!inlineHtmlArtifactPreview &&
							getHtmlArtifactSource(normalizedContent) !== null) ||
							(shouldAutoOpenSvgPreview && isSvgCode))
					) {
						lastAutoOpenedArtifactKey = autoOpenKey;
						if (isSvgCode) {
							artifactPreviewTarget.set({ messageId: id, type: 'svg', content: code });
						} else {
							artifactPreviewTarget.set({ messageId: id, type: 'iframe' });
						}
						showOverview.set(false);
						showArtifacts.set(true);
						showControls.set(true);
					}
				}}
			/>
		{:else if inlineHtmlArtifactMedia && inlineHtmlArtifactMedia.before.length > 0}
			<Markdown
				id={`${id}-html-media-before`}
				content={companionImagesToMarkdown(inlineHtmlArtifactMedia.before)}
				{model}
				save={false}
				streaming={false}
				{generatedFiles}
				transitionMode={currentTransitionMode}
				sourceIds={resolvedSourceIds}
				{onSourceClick}
				{onTaskClick}
			/>
		{/if}

		{#if inlineHtmlArtifactPreview}
			<div
				class="relative group/html-preview {showInlineHtmlArtifactOriginalText
					? 'mt-4 border-t border-gray-100 pt-4 dark:border-gray-800'
					: ''}"
				data-halo-inline-html-preview="true"
			>
				<!--
					Preview options (copy source, original text, original colours) live in
					one small corner control instead of a permanent button row. It is a real
					button in the tab order with a label, so keyboard, screen reader and touch
					users reach it; on pointer devices it only fades in fully on hover.
				-->
				<div
					class={inlineHtmlToolbarRow
						? 'mb-1.5 flex min-h-7 items-center gap-2'
						: `absolute right-2 z-10 ${showInlineHtmlArtifactOriginalText ? 'top-6' : 'top-2'}`}
					data-halo-inline-html-toolbar={inlineHtmlToolbarRow ? 'row' : 'overlay'}
				>
					{#if inlineHtmlToolbarRow}
						{#if runActivitySummary}
							<button
								type="button"
								class="flex min-w-0 flex-1 items-center gap-1.5 rounded-lg px-1.5 py-1 text-left text-xs text-gray-500 transition-colors hover:bg-gray-100 hover:text-gray-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-500/60 dark:text-gray-400 dark:hover:bg-gray-800/60 dark:hover:text-gray-200"
								aria-expanded={showRunActivity}
								data-halo-run-summary
								on:click={() => {
									showRunActivity = !showRunActivity;
								}}
							>
								<span
									class="flex size-4 shrink-0 items-center justify-center transition-transform duration-200 {showRunActivity
										? ''
										: '-rotate-90'}"
								>
									<ChevronDown strokeWidth="2.5" className="size-3" />
								</span>
								<span class="truncate tabular-nums">{runActivitySummary}</span>
							</button>
						{:else}
							<div class="flex-1"></div>
						{/if}
					{/if}
				<div class="shrink-0" data-halo-inline-html-original-text-toggle="true">
					<Dropdown bind:show={showInlineHtmlPreviewMenu} side="bottom" align="end">
						<Tooltip content={$i18n.t('Preview options')} placement="bottom">
							<button
								type="button"
								class="flex size-7 items-center justify-center rounded-lg border border-gray-200/80 bg-white/90 text-gray-600 shadow-sm backdrop-blur transition-opacity hover:text-gray-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-500/60 dark:border-gray-700/70 dark:bg-gray-900/85 dark:text-gray-300 dark:hover:text-gray-100 {$mobile ||
								showInlineHtmlPreviewMenu
									? 'opacity-100'
									: 'opacity-60 group-hover/html-preview:opacity-100 focus-visible:opacity-100'}"
								aria-label={$i18n.t('Preview options')}
								aria-haspopup="menu"
								aria-expanded={showInlineHtmlPreviewMenu}
							>
								<EllipsisHorizontal className="size-4" strokeWidth="2" />
							</button>
						</Tooltip>

						<div slot="content">
							<DropdownMenu.Content
								class="w-56 rounded-2xl px-1.5 py-1.5 border border-gray-300/30 dark:border-gray-700/50 z-50 bg-white dark:bg-gray-850 dark:text-white shadow-lg"
								sideOffset={6}
								side="bottom"
								align="end"
								transition={flyAndScale}
							>
								{#if inlineHtmlArtifactSource}
									<DropdownMenu.Item
										class={INLINE_HTML_PREVIEW_MENU_ITEM_CLASS}
										on:click={() => {
											showInlineHtmlPreviewMenu = false;
											void copyInlineHtmlArtifactSource();
										}}
									>
										<Copy class="size-4 shrink-0" strokeWidth={1.75} />
										<span>{$i18n.t('Copy HTML')}</span>
									</DropdownMenu.Item>
									<DropdownMenu.Item
										class={INLINE_HTML_PREVIEW_MENU_ITEM_CLASS}
										data-halo-inline-html-keep-item="true"
										on:click={() => {
											showInlineHtmlPreviewMenu = false;
											if (inlineHtmlArtifactSource)
												void keepPreviewedPage(inlineHtmlArtifactSource, $chatId, id);
										}}
									>
										<AppWindow class="size-4 shrink-0" strokeWidth={1.75} />
										<span>收藏为小网页</span>
									</DropdownMenu.Item>
								{/if}
								<DropdownMenu.Item
									class={INLINE_HTML_PREVIEW_MENU_ITEM_CLASS}
									data-halo-inline-html-copy-image-item="true"
									disabled={inlineHtmlImageBusy}
									on:click={() => {
										showInlineHtmlPreviewMenu = false;
										copyInlineHtmlAsImage();
									}}
								>
									<ImageIcon class="size-4 shrink-0" strokeWidth={1.75} />
									<span>{$i18n.t('Copy as image')}</span>
								</DropdownMenu.Item>
								<DropdownMenu.Item
									class={INLINE_HTML_PREVIEW_MENU_ITEM_CLASS}
									data-halo-inline-html-save-image-item="true"
									disabled={inlineHtmlImageBusy}
									on:click={() => {
										showInlineHtmlPreviewMenu = false;
										void openInlineHtmlAsImage();
									}}
								>
									<ImageDown class="size-4 shrink-0" strokeWidth={1.75} />
									<span>{$i18n.t('Save as image')}</span>
								</DropdownMenu.Item>
								<DropdownMenu.Item
									class={INLINE_HTML_PREVIEW_MENU_ITEM_CLASS}
									data-halo-inline-html-original-text-item="true"
									on:click={() => {
										showInlineHtmlPreviewMenu = false;
										showInlineHtmlArtifactOriginalText = !showInlineHtmlArtifactOriginalText;
									}}
								>
									<FileText class="size-4 shrink-0" strokeWidth={1.75} />
									<span>
										{showInlineHtmlArtifactOriginalText
											? $i18n.t('Hide original text')
											: $i18n.t('Show original text')}
									</span>
								</DropdownMenu.Item>
								{#if $isDarkMode}
									<DropdownMenu.Item
										class={INLINE_HTML_PREVIEW_MENU_ITEM_CLASS}
										data-halo-inline-html-original-colors-item="true"
										on:click={() => {
											showInlineHtmlPreviewMenu = false;
											inlineHtmlPreviewUseOriginalColors = !inlineHtmlPreviewUseOriginalColors;
										}}
									>
										<Palette class="size-4 shrink-0" strokeWidth={1.75} />
										<span>
											{inlineHtmlPreviewUseOriginalColors
												? $i18n.t('Use dark theme adaptation')
												: $i18n.t('Show original colors')}
										</span>
									</DropdownMenu.Item>
								{/if}
							</DropdownMenu.Content>
						</div>
					</Dropdown>
				</div>
				</div>
				{#if inlineHtmlToolbarRow && runActivitySummary && showRunActivity}
					<div class="mb-2" data-halo-run-activity>
						<ToolCallGroup
							id={`${id}-run-activity`}
							tokens={runToolTokens}
							streaming={false}
							expanded
						/>
					</div>
				{/if}
				<!--
					Each document gets its own iframe element. Swapping `srcdoc` on an
					already-inserted frame while its initial (empty) navigation is still
					in flight makes Chromium drop the new document - the frame stays
					blank and never reports a height. That is exactly what happens when
					a chat is re-opened: the same-origin images are already cached, so
					the inlined document arrives within the same task the frame was
					inserted. A fresh element whose first navigation is the final
					document always loads.
				-->
				{#key inlineHtmlPreviewDocument}
					<iframe
						bind:this={inlineHtmlPreviewFrame}
						title={$i18n.t('HTML Preview')}
						srcdoc={inlineHtmlPreviewDocument ?? ''}
						sandbox={HTML_PREVIEW_SANDBOX}
						referrerpolicy={HTML_PREVIEW_REFERRER_POLICY}
						class="block w-full overflow-hidden rounded-lg border-0 {inlineHtmlPreviewColorScheme ===
						'dark'
							? 'bg-[var(--surface-overlay)]'
							: 'bg-white'}"
						data-halo-color-scheme={inlineHtmlPreviewColorScheme}
						style={`height: ${inlineHtmlPreviewSizing.height}px;`}
					></iframe>
				{/key}
			</div>
			{#if inlineHtmlArtifactMedia && inlineHtmlArtifactMedia.after.length > 0}
				<div class="mt-3">
					<Markdown
						id={`${id}-html-media-after`}
						content={companionImagesToMarkdown(inlineHtmlArtifactMedia.after)}
						{model}
						save={false}
						streaming={false}
						{generatedFiles}
						transitionMode={currentTransitionMode}
						sourceIds={resolvedSourceIds}
						{onSourceClick}
						{onTaskClick}
					/>
				</div>
			{/if}
		{/if}
	</div>

	{#if floatingButtons && model}
		<FloatingButtons
			{id}
			model={model?.id}
			messages={createMessagesList(history, id)}
			{actions}
			{pendingSelection}
			{pendingSelectionPosition}
			threads={currentMessageThreads}
			{threadLayouts}
			activeThreadId={$expandedSelectionThreadId}
			onThreadsChange={updateMessageThreads}
			onSetActiveThread={(threadId) => {
				clearPendingSelection();
				expandedSelectionThreadId.set(threadId);
				scheduleThreadLayoutSync();
			}}
			onClearPendingSelection={clearPendingSelection}
			onAdd={handleFloatingAdd}
		/>
	{/if}
</div>

{#if needsTruncation && !isExpanded}
	<div
		class="relative -mt-20 pt-20 bg-gradient-to-t from-[var(--sc-surface,#ffffff)] via-[var(--sc-surface,#ffffff)]/85 dark:from-gray-900 dark:via-none to-transparent"
		data-halo-show-more
	>
		<div class="flex justify-center py-2">
			<button
				type="button"
				class="px-4 py-1.5 text-xs font-medium text-[var(--sc-text,#131d33)] dark:text-gray-300
					bg-[var(--sc-surface,#ffffff)] dark:bg-gray-800 hover:bg-[var(--sc-bg,#f5f6f9)] dark:hover:bg-gray-700
					rounded-full border border-[var(--surface-border-strong)] dark:border-gray-700 shadow-xs dark:shadow-none
					focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--halo-focus)]
					transition-colors duration-150"
				on:click={() => {
					isExpanded = true;
				}}
			>
				{$i18n.t('Show more')}
			</button>
		</div>
	</div>
{/if}

<ImagePreview bind:show={showImagePreview} src={imagePreviewSrc} alt={imagePreviewAlt} />
<ImagePreview
	bind:show={showInlineHtmlImage}
	src={inlineHtmlImageUrl}
	alt={inlineHtmlImageAlt}
	actions={inlineHtmlImageActions}
/>

<style>
	:global(.message-outline-anchor) {
		scroll-margin-top: 1.5rem;
	}

	:global(.message-outline-anchor-target) {
		animation: message-outline-anchor-flash 900ms ease;
	}

	@keyframes message-outline-anchor-flash {
		0% {
			background-color: rgba(56, 189, 248, 0.18);
			box-shadow: 0 0 0 0 rgba(56, 189, 248, 0.18);
		}

		45% {
			background-color: rgba(56, 189, 248, 0.28);
			box-shadow: 0 0 0 0.45rem rgba(56, 189, 248, 0.12);
		}

		100% {
			background-color: transparent;
			box-shadow: 0 0 0 0 rgba(56, 189, 248, 0);
		}
	}

	:global(::highlight(selection-thread)) {
		background: transparent;
		text-decoration: underline dashed 1.5px;
		text-decoration-color: color-mix(in oklab, var(--color-primary-500) 42%, transparent);
		text-underline-offset: 3px;
	}

	:global(::highlight(selection-thread-active)) {
		background: rgba(56, 189, 248, 0.08);
		text-decoration: underline dashed 2px;
		text-decoration-color: rgba(14, 165, 233, 0.7);
		text-underline-offset: 3px;
	}

	:global(.message-selection-surface ::selection) {
		background: color-mix(in oklab, var(--color-primary-500) 24%, transparent);
	}

	:global(.dark .message-selection-surface ::selection) {
		background: rgba(56, 189, 248, 0.3);
	}

	:global([data-inline-citations-hidden='true'] [data-inline-citation='true']) {
		display: none !important;
	}
</style>
