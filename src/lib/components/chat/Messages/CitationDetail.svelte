<script lang="ts">
	import { getContext } from 'svelte';
	import Tooltip from '$lib/components/common/Tooltip.svelte';
	import { WEBUI_API_BASE_URL } from '$lib/constants';
	import { settings } from '$lib/stores';
	import { getCitationEntries } from '$lib/utils/citations';
	import {
		hardenHtmlPreviewDocument,
		HTML_PREVIEW_REFERRER_POLICY,
		HTML_PREVIEW_SANDBOX
	} from '$lib/utils/html-preview';
	import { decodeString, getTextFragmentUrl } from '$lib/utils/marked/citation-extension';
	import { findCitedParagraph, paragraphLink } from '$lib/utils/cited-paragraph';
	import Markdown from './Markdown.svelte';

	const i18n = getContext('i18n');

	/** The citation's source details; shared by CitationsModal and the chat side pane. */
	export let citation;
	export let showPercentage = false;
	export let showRelevance = true;
	/** The answer's sentence the [n] chip followed: its closest paragraph is shown first. */
	export let claim = '';
	export let onClose: () => void = () => {};
	/** In the side pane the list takes the pane's height instead of a fixed one. */
	export let inPane = false;

	let mergedDocuments: any[] = [];

	function calculatePercentage(distance: number) {
		if (typeof distance !== 'number') return null;
		if (distance < 0) return 0;
		if (distance > 1) return 100;
		return Math.round(distance * 10000) / 100;
	}

	function getRelevanceColor(percentage: number) {
		if (percentage >= 80)
			return 'bg-green-200 dark:bg-green-800 text-green-800 dark:text-green-200';
		if (percentage >= 60)
			return 'bg-yellow-200 dark:bg-yellow-800 text-yellow-800 dark:text-yellow-200';
		if (percentage >= 40)
			return 'bg-orange-200 dark:bg-orange-800 text-orange-800 dark:text-orange-200';
		return 'bg-red-200 dark:bg-red-800 text-red-800 dark:text-red-200';
	}

	$: if (citation) {
		mergedDocuments = getCitationEntries(citation).map(({ document, metadata, distance }) => {
			return {
				source: citation.source,
				document: typeof document === 'string' ? document : `${document ?? ''}`,
				metadata,
				distance
			};
		});
		if (mergedDocuments.every((doc) => doc.distance !== undefined)) {
			mergedDocuments = mergedDocuments.sort(
				(a, b) => (b.distance ?? Infinity) - (a.distance ?? Infinity)
			);
		}
	} else {
		mergedDocuments = [];
	}

	$: cited = claim ? findCitedParagraph(claim, mergedDocuments) : null;
	$: citedDocument = cited ? mergedDocuments[cited.documentIndex] : null;
	$: citedLink = cited && citedDocument && isLinkable(citedDocument)
		? citedDocument.metadata?.file_id
			? getSourceUrl(citedDocument)
			: paragraphLink(getSourceUrl(citedDocument), cited.paragraph)
		: '';

	// Source URLs come from search results; only real web links become hrefs.
	const isWebUrl = (url: unknown): url is string =>
		typeof url === 'string' && /^https?:\/\//i.test(url.trim());

	function getSourceUrl(document: any): string {
		if (document?.metadata?.file_id) {
			return `${WEBUI_API_BASE_URL}/files/${document.metadata.file_id}/content${document?.metadata?.page !== undefined ? `#page=${document.metadata.page + 1}` : ''}`;
		}
		if (isWebUrl(document?.source?.url)) {
			return document.source.url.trim();
		}
		return '#';
	}

	function isLinkable(document: any): boolean {
		return !!(document?.metadata?.file_id || isWebUrl(document?.source?.url));
	}

	// Web pages carry their page title; the source name is the URL itself.
	$: pageTitle = String(mergedDocuments?.[0]?.metadata?.title ?? '')
		.replace(/\s+/g, ' ')
		.trim();
	$: sourceName = decodeString(citation?.source?.name ?? '');
	$: heading = pageTitle || sourceName;
</script>

<div class={inPane ? 'flex flex-col h-full min-h-0' : ''}>
		<!-- Header: source name as clickable link -->
		<div class="flex justify-between dark:text-gray-300 px-4.5 pt-3 pb-2">
			<div class="text-lg font-medium self-center flex items-center gap-2 min-w-0 flex-1 mr-3">
				{#if heading}
					{@const firstDoc = mergedDocuments?.[0]}
					<div class="flex flex-col min-w-0">
						{#if isLinkable(firstDoc)}
							<Tooltip
								className="w-fit min-w-0"
								content={firstDoc?.source?.url?.includes('http')
									? $i18n.t('Open link')
									: $i18n.t('Open file')}
								placement="top-start"
								tippyOptions={{ duration: [500, 0] }}
							>
								<a
									class="hover:text-gray-500 dark:hover:text-gray-100 underline grow line-clamp-1"
									href={getSourceUrl(firstDoc)}
									target="_blank"
									rel="noopener noreferrer"
								>
									{heading}
								</a>
							</Tooltip>
						{:else}
							<span class="line-clamp-1">{heading}</span>
						{/if}
						{#if pageTitle && sourceName && pageTitle !== sourceName}
							<span class="text-xs font-normal text-gray-500 dark:text-gray-400 truncate">
								{sourceName}
							</span>
						{/if}
					</div>
				{:else}
					{$i18n.t('Citation')}
				{/if}
			</div>
			<button
				class="self-center shrink-0"
				aria-label={$i18n.t('Close')}
				on:click={onClose}
			>
				<svg
					xmlns="http://www.w3.org/2000/svg"
					viewBox="0 0 20 20"
					fill="currentColor"
					class="w-5 h-5"
				>
					<path
						d="M6.28 5.22a.75.75 0 00-1.06 1.06L8.94 10l-3.72 3.72a.75.75 0 101.06 1.06L10 11.06l3.72 3.72a.75.75 0 101.06-1.06L11.06 10l3.72-3.72a.75.75 0 00-1.06-1.06L10 8.94 6.28 5.22z"
					/>
				</svg>
			</button>
		</div>

		{#if cited}
			<div
				class="mx-5 mb-3 rounded-xl border border-amber-300/60 dark:border-amber-500/30 bg-amber-50/70 dark:bg-amber-500/10 px-3.5 py-2.5"
			>
				<div class="flex items-center gap-2 text-xs font-medium text-amber-800 dark:text-amber-300">
					<span>{$i18n.t('The passage this sentence cites')}</span>
					{#if Number.isInteger(citedDocument?.metadata?.page)}
						<span class="font-normal opacity-80">
							({$i18n.t('page')} {citedDocument.metadata.page + 1})
						</span>
					{/if}
					{#if citedLink}
						<a
							class="ml-auto shrink-0 font-normal underline hover:text-amber-950 dark:hover:text-amber-100"
							href={citedLink}
							target="_blank"
							rel="noopener noreferrer"
						>
							{citedDocument?.metadata?.file_id
								? $i18n.t('Open file')
								: $i18n.t('Open at this passage')}
						</a>
					{/if}
				</div>
				<p class="mt-1.5 text-sm leading-relaxed text-gray-800 dark:text-gray-100 whitespace-pre-line">
					{cited.paragraph}
				</p>
				<p class="mt-1.5 text-xs text-gray-500 dark:text-gray-400 line-clamp-2">
					{$i18n.t('Cited for')}: {claim}
				</p>
			</div>
		{/if}

		<div
			class="flex flex-col md:flex-row w-full px-5 pb-5 md:space-x-4 {inPane ? 'flex-1 min-h-0' : ''}"
		>
			<div
				class="flex flex-col w-full dark:text-gray-200 overflow-y-auto scrollbar-thin gap-1 {inPane
					? 'h-full'
					: 'max-h-[22rem]'}"
			>
				{#each mergedDocuments as document, documentIdx}
					<div class="flex flex-col w-full gap-2">
						<!-- Content header with inline relevance -->
						<div>
							<div
								class="text-sm font-medium dark:text-gray-300 flex items-center gap-2 w-fit mb-1"
							>
								{#if document.source?.url?.includes('http')}
									{@const snippetUrl = getTextFragmentUrl(document)}
									{#if snippetUrl}
										<a
											href={snippetUrl}
											target="_blank"
											class="underline hover:text-gray-500 dark:hover:text-gray-100"
										>
											{$i18n.t('Content')}
										</a>
									{:else}
										{$i18n.t('Content')}
									{/if}
								{:else}
									{$i18n.t('Content')}
								{/if}

								{#if showRelevance && document.distance !== undefined}
									<Tooltip
										className="w-fit"
										content={$i18n.t('Relevance')}
										placement="top-start"
										tippyOptions={{ duration: [500, 0] }}
									>
										<div class="text-sm dark:text-gray-400 flex items-center gap-2 w-fit">
											{#if showPercentage}
												{@const percentage = calculatePercentage(document.distance)}

												{#if typeof percentage === 'number'}
													<span
														class={`px-1 rounded-sm text-xs font-medium ${getRelevanceColor(percentage)}`}
													>
														{percentage.toFixed(2)}%
													</span>
												{/if}
											{:else if typeof document?.distance === 'number'}
												<span class="text-gray-500 dark:text-gray-500">
													({(document?.distance ?? 0).toFixed(4)})
												</span>
											{/if}
										</div>
									</Tooltip>
								{/if}

								{#if Number.isInteger(document?.metadata?.page)}
									<span class="text-sm text-gray-500 dark:text-gray-400">
										({$i18n.t('page')}
										{document.metadata.page + 1})
									</span>
								{/if}
							</div>

							{#if !document.document?.trim()}
								<div class="text-sm text-gray-500 dark:text-gray-400">
									{$i18n.t('No page text was captured for this source.')}
									{#if isLinkable(document)}
										<a
											class="underline hover:text-gray-700 dark:hover:text-gray-200"
											href={getSourceUrl(document)}
											target="_blank"
											rel="noopener noreferrer"
										>
											{document?.source?.url?.includes('http')
												? $i18n.t('Open link')
												: $i18n.t('Open file')}
										</a>
									{/if}
								</div>
							{:else if document.metadata?.html}
								<iframe
									class="w-full border-0 h-auto rounded-none"
									sandbox={HTML_PREVIEW_SANDBOX}
									referrerpolicy={HTML_PREVIEW_REFERRER_POLICY}
									srcdoc={hardenHtmlPreviewDocument(document.document)}
									title={$i18n.t('Content')}
								></iframe>
							{:else if $settings?.renderMarkdownInPreviews ?? true}
								<div class="text-sm dark:text-gray-400 markdown-prose">
									<Markdown
										id={`citation-${documentIdx}`}
										content={document.document?.trim()?.replace(/\n\n+/g, '\n\n') ?? ''}
									/>
								</div>
							{:else}
								<pre class="text-sm dark:text-gray-400 whitespace-pre-line">{document.document
										.trim()
										.replace(/\n\n+/g, '\n\n')}</pre>
							{/if}
						</div>
					</div>

					{#if documentIdx !== mergedDocuments.length - 1}
						<hr class="border-gray-100 dark:border-gray-850 my-2" />
					{/if}
				{/each}
			</div>
		</div>
	</div>
