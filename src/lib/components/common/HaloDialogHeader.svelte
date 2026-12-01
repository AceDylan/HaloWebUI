<script lang="ts">
	/**
	 * One header for dialogs: the title (default slot) in the display face, an optional line
	 * under it, actions (slot "actions") and the close key. Styles: halo.css "Halo dialog header".
	 */
	import { getContext } from 'svelte';
	import type { Writable } from 'svelte/store';
	import XMark from '$lib/components/icons/XMark.svelte';

	const i18n = getContext<Writable<{ t: (key: string) => string }> | undefined>('i18n');

	export let subtitle = '';
	export let onClose: (() => void) | null = null;
	export let className = '';
</script>

<div class="halo-dialog-header {className}">
	<div class="min-w-0 flex-1">
		<h2 class="halo-dialog-header__title"><slot /></h2>
		{#if subtitle}
			<p class="halo-dialog-header__sub">{subtitle}</p>
		{/if}
	</div>
	<div class="halo-dialog-header__actions">
		<slot name="actions" />
		{#if onClose}
			<button
				type="button"
				class="halo-dialog-header__close halo-tap-target"
				aria-label={$i18n?.t?.('Close') ?? 'Close'}
				on:click={onClose}
			>
				<XMark className="size-4" strokeWidth="2" />
			</button>
		{/if}
	</div>
</div>
