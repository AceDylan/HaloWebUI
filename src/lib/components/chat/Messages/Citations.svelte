<script lang="ts">
	import { getContext, onDestroy } from 'svelte';
	import CitationsModal from './CitationsModal.svelte';
	import ChevronDown from '$lib/components/icons/ChevronDown.svelte';
	import GlobeAlt from '$lib/components/icons/GlobeAlt.svelte';
	import Document from '$lib/components/icons/Document.svelte';
	import { getCitationList } from '$lib/utils/citations';
	import { getDisplayTitle, decodeString } from '$lib/utils/marked/citation-extension';
	import { citationPane, citationPaneAvailable, showControls } from '$lib/stores';

	const i18n = getContext('i18n');

	export let id = '';
	export let sources = [];

	let citations = [];
	let showPercentage = false;
	let showRelevance = true;

	let showCitationModal = false;
	let selectedCitation: any = null;
	let selectedClaim = '';
	let showCitations = false;

	let buttonEl: HTMLElement;
	let dropdownEl: HTMLElement | null = null;
	let openAbove = false;
	// The dropdown is moved to <body> and anchored to the pill button with
	// position:fixed. Inside the message it was clipped: the bubble hides
	// overflow, and a chat opened from its link renders each message with
	// `content-visibility: auto`, whose containment makes the message the
	// containing block of fixed children and clips them to it - the list opened
	// off-position and invisible.
	let dropdownStyle = '';

	function portal(node: HTMLElement) {
		document.body.appendChild(node);
		return {
			destroy() {
				node.remove();
			}
		};
	}

	function computeDropdownStyle() {
		if (!buttonEl || typeof window === 'undefined') return;
		const rect = buttonEl.getBoundingClientRect();
		const spaceBelow = window.innerHeight - rect.bottom;
		openAbove = spaceBelow < 260;
		const base =
			`position: fixed; left: ${Math.round(rect.left)}px; z-index: 9999; ` +
			`min-width: ${Math.max(200, Math.round(rect.width))}px; max-width: 320px; ` +
			`max-height: 240px; overflow-y: auto;`;
		dropdownStyle = openAbove
			? `${base} bottom: ${Math.round(window.innerHeight - rect.top + 6)}px;`
			: `${base} top: ${Math.round(rect.bottom + 6)}px;`;
	}

	function handleOutsidePointer(event: PointerEvent) {
		const target = event.target as Node;
		if (buttonEl?.contains(target) || dropdownEl?.contains(target)) {
			return;
		}
		closeDropdown();
	}

	function bindGlobalListeners(bind: boolean) {
		if (typeof window === 'undefined') return;
		const fn = (bind ? window.addEventListener : window.removeEventListener).bind(window);
		fn('scroll', computeDropdownStyle, true);
		fn('resize', computeDropdownStyle);
		fn('pointerdown', handleOutsidePointer, true);
	}

	function openDropdown() {
		computeDropdownStyle();
		showCitations = true;
		bindGlobalListeners(true);
	}

	function closeDropdown() {
		showCitations = false;
		bindGlobalListeners(false);
	}

	function toggleDropdown() {
		if (showCitations) {
			closeDropdown();
		} else {
			openDropdown();
		}
	}

	onDestroy(() => {
		bindGlobalListeners(false);
	});

	function calculateShowRelevance(sources: any[]) {
		const distances = sources.flatMap((citation) => citation.distances ?? []);
		const inRange = distances.filter((d) => d !== undefined && d >= -1 && d <= 1).length;
		const outOfRange = distances.filter((d) => d !== undefined && (d < -1 || d > 1)).length;

		if (distances.length === 0) {
			return false;
		}

		if (
			(inRange === distances.length - 1 && outOfRange === 1) ||
			(outOfRange === distances.length - 1 && inRange === 1)
		) {
			return false;
		}

		return true;
	}

	function shouldShowPercentage(sources: any[]) {
		const distances = sources.flatMap((citation) => citation.distances ?? []);
		return distances.every((d) => d !== undefined && d >= -1 && d <= 1);
	}

	function isWebCitation(citation: any): boolean {
		return (
			citation.id?.startsWith('http://') ||
			citation.id?.startsWith('https://') ||
			citation.source?.url?.includes('http') ||
			citation.source?.name?.startsWith('http://') ||
			citation.source?.name?.startsWith('https://')
		);
	}

	$: {
		citations = getCitationList(sources);
		showRelevance = calculateShowRelevance(citations);
		showPercentage = shouldShowPercentage(citations);
	}

	function normalizeCitationIndex(indexOrIdentifier: number | string | null | undefined): number | null {
		if (typeof indexOrIdentifier === 'number' && Number.isInteger(indexOrIdentifier)) {
			return indexOrIdentifier;
		}

		if (typeof indexOrIdentifier === 'string') {
			const match = indexOrIdentifier.match(/^(\d+)/);
			if (match) {
				return Number.parseInt(match[1], 10);
			}
		}

		return null;
	}

	export function openCitationByIndex(
		indexOrIdentifier: number | string | null | undefined,
		claim = ''
	): boolean {
		const index = normalizeCitationIndex(indexOrIdentifier);
		if (index === null || index < 1) {
			return false;
		}

		const citation = citations[index - 1];
		if (!citation) {
			return false;
		}

		openCitation(citation, claim);
		return true;
	}

	// Beside the chat at desktop width (the answer stays readable), else a dialog.
	function openCitation(citation: Record<string, unknown>, claim = '') {
		if ($citationPaneAvailable) {
			citationPane.set({ citation, claim, showPercentage, showRelevance });
			showControls.set(true);
			return;
		}
		selectedCitation = citation;
		selectedClaim = claim;
		showCitationModal = true;
	}
</script>

<CitationsModal
	bind:show={showCitationModal}
	citation={selectedCitation}
	claim={selectedClaim}
	{showPercentage}
	{showRelevance}
/>

{#if citations.length > 0}
	{@const hasWebCitations = citations.some((c) => isWebCitation(c))}
	<div class="-mx-0.5 relative">
		<!-- Compact pill button -->
		<button
			bind:this={buttonEl}
			class="halo-source-chip flex items-center gap-1.5"
			aria-expanded={showCitations}
			aria-label={citations.length === 1
				? $i18n.t('1 Source')
				: $i18n.t('{{COUNT}} Sources', { COUNT: citations.length })}
			on:click={toggleDropdown}
		>
			{#if hasWebCitations}
				<GlobeAlt className="size-4 shrink-0" strokeWidth="2" />
			{:else}
				<Document className="size-4 shrink-0" strokeWidth="2" />
			{/if}
			<span class="translate-y-px">
				{#if citations.length === 1}
					{$i18n.t('1 Source')}
				{:else}
					{$i18n.t('{{COUNT}} Sources', { COUNT: citations.length })}
				{/if}
			</span>
			<div class="shrink-0 transition-transform duration-200" class:rotate-180={showCitations}>
				<ChevronDown strokeWidth="3.5" className="size-3.5" />
			</div>
		</button>

		<!-- Expanded source list (fixed-positioned, anchored to the pill button) -->
		{#if showCitations}
			<div
				use:portal
				bind:this={dropdownEl}
				class="halo-source-menu flex flex-col gap-0.5 rounded-xl p-1"
				style={dropdownStyle}
			>
				{#each citations as citation, idx}
					{@const _rawCitationLabel =
						citation.source?.name ||
						citation.source?.url ||
						(typeof citation.id === 'string' && citation.id !== 'N/A' ? citation.id : '') ||
						''}
					<button
						id={`source-${id}-${idx + 1}`}
						class="no-toggle outline-hidden flex items-center gap-2 px-2 py-1.5
							rounded-lg hover:bg-gray-50 dark:hover:bg-gray-850 transition
							w-full text-left group"
						on:click={() => {
							openCitation(citation);
							closeDropdown();
						}}
					>
						<span
							class="halo-source-icon flex-shrink-0 size-5 rounded-md bg-gray-100 dark:bg-gray-800
								flex items-center justify-center text-gray-400 dark:text-gray-500"
						>
							{#if isWebCitation(citation)}
								<GlobeAlt className="size-3" strokeWidth="2" />
							{:else}
								<Document className="size-3" strokeWidth="2" />
							{/if}
						</span>
						<span
							class="text-xs text-gray-600 dark:text-gray-300
								group-hover:text-gray-900 dark:group-hover:text-white
								transition truncate flex-1"
						>
							{#if _rawCitationLabel.trim()}
								{getDisplayTitle(decodeString(_rawCitationLabel), 60, 30, 20)}
							{:else}
								{$i18n.t('Source')} {idx + 1}
							{/if}
						</span>
					</button>
				{/each}
			</div>
		{/if}
	</div>
{/if}
