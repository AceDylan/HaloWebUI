<script lang="ts">
	import type { i18n as I18n } from 'i18next';
	import type { Readable } from 'svelte/store';
	import { getContext, onMount } from 'svelte';
	import { toast } from 'svelte-sonner';
	import { Copy } from 'lucide-svelte';

	import { copyToClipboard } from '$lib/utils';
	import { ensureKatexCopyTextEnabled, getKatexCopyText } from '$lib/utils/katex-copy';
	import { KATEX_STRICT } from '$lib/utils/katex-options';
	import { katexNow, katexReady, loadKatex } from '$lib/utils/katex-loader';
	import { settings } from '$lib/stores';

	const i18n = getContext<Readable<I18n>>('i18n');

	export let content: string;
	export let displayMode: boolean = false;
	export let source: string | null = null;

	const copyFormula = async () => {
		const copied = await copyToClipboard(
			getKatexCopyText({
				source,
				content,
				displayMode
			})
		);

		if (copied) {
			toast.success($i18n.t('Copying to clipboard was successful!'));
		} else {
			toast.error($i18n.t('Failed to copy'));
		}
	};

	// KaTeX loads with the first formula on the page (katex-loader.ts); until then the formula
	// shows its TeX source, after it the same markup as always.
	$: rendered = $katexReady
		? katexNow()!.renderToString(content, {
				displayMode,
				throwOnError: false,
				strict: KATEX_STRICT
			})
		: null;

	onMount(() => {
		if (!katexNow()) void loadKatex().catch(() => {});
		void ensureKatexCopyTextEnabled();
	});
</script>

{#if displayMode}
	<div class="katex-copy-container katex-copy-container-block group">
		{#if $settings?.showFormulaQuickCopyButton ?? true}
			<button
				type="button"
				class="katex-copy-button"
				title={$i18n.t('Copy')}
				aria-label={$i18n.t('Copy')}
				on:click|stopPropagation={copyFormula}
			>
				<Copy class="size-3.5" strokeWidth={2.1} />
			</button>
		{/if}

		{#if rendered !== null}
			{@html rendered}
		{:else}
			<span class="katex-pending">{source ?? content}</span>
		{/if}
	</div>
{:else}
	<span class="katex-copy-container katex-copy-container-inline group">
		{#if $settings?.showFormulaQuickCopyButton ?? true}
			<button
				type="button"
				class="katex-copy-button"
				title={$i18n.t('Copy')}
				aria-label={$i18n.t('Copy')}
				on:click|stopPropagation={copyFormula}
			>
				<Copy class="size-3" strokeWidth={2.1} />
			</button>
		{/if}

		{#if rendered !== null}
			{@html rendered}
		{:else}
			<span class="katex-pending">{source ?? content}</span>
		{/if}
	</span>
{/if}

<style>
	.katex-copy-container {
		position: relative;
		max-width: 100%;
	}

	/* the TeX source for the moment KaTeX takes to load */
	.katex-pending {
		font-family: var(--font-mono, ui-monospace, monospace);
		font-size: 0.92em;
		opacity: 0.7;
		white-space: pre-wrap;
	}

	.katex-copy-container-inline {
		display: inline-block;
		vertical-align: baseline;
	}

	.katex-copy-container-block {
		display: block;
	}

	.katex-copy-button {
		position: absolute;
		z-index: 10;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		border: none;
		border-radius: 9999px;
		padding: 0.25rem;
		background: rgba(255, 255, 255, 0.92);
		color: rgb(75 85 99);
		box-shadow: 0 1px 2px rgba(15, 23, 42, 0.16);
		opacity: 0;
		pointer-events: none;
		transition:
			opacity 0.15s ease,
			transform 0.15s ease,
			background-color 0.15s ease;
	}

	.katex-copy-container:hover .katex-copy-button,
	.katex-copy-container:focus-within .katex-copy-button,
	.katex-copy-button:focus-visible {
		opacity: 1;
		pointer-events: auto;
	}

	.katex-copy-button:hover {
		transform: scale(1.04);
		background: rgb(255 255 255);
	}

	.katex-copy-button:focus-visible {
		outline: 2px solid color-mix(in oklab, var(--color-primary-500) 65%, transparent);
		outline-offset: 2px;
	}

	.katex-copy-container-inline .katex-copy-button {
		top: -0.55rem;
		right: -0.55rem;
	}

	.katex-copy-container-block .katex-copy-button {
		top: 0.5rem;
		right: 0.5rem;
	}

	:global(.dark) .katex-copy-button {
		background: rgba(17, 24, 39, 0.94);
		color: rgb(229 231 235);
		box-shadow: 0 1px 3px rgba(0, 0, 0, 0.34);
	}

	:global(.dark) .katex-copy-button:hover {
		background: rgb(31 41 55);
	}
</style>
