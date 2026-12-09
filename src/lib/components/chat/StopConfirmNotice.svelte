<script lang="ts">
	// Between pressing stop and the server saying the reply is over (chat-stop.ts). Most stops
	// are confirmed at once, so it only appears when one takes a moment or was not confirmed.
	import { getContext, onDestroy } from 'svelte';
	import { fade } from 'svelte/transition';
	import type { StopNotice } from './chat-stop';

	const i18n = getContext('i18n');

	export let notice: StopNotice = null;
	export let onRetry: () => unknown = () => {};

	const SHOW_AFTER_MS = 800;
	let shown = false;
	let timer: ReturnType<typeof setTimeout> | null = null;

	const follow = (value: StopNotice) => {
		if (value && !shown && !timer) {
			timer = setTimeout(() => {
				timer = null;
				shown = true;
			}, SHOW_AFTER_MS);
		} else if (!value) {
			if (timer) clearTimeout(timer);
			timer = null;
			shown = false;
		}
	};
	$: follow(notice);

	onDestroy(() => {
		if (timer) clearTimeout(timer);
	});
</script>

{#if notice && shown}
	<div
		class="mx-auto mb-2 flex w-full max-w-3xl flex-wrap items-center gap-x-2 gap-y-1 rounded-xl bg-amber-500/10 px-3 py-1.5 text-xs text-amber-800 dark:text-amber-200"
		transition:fade={{ duration: 120 }}
		role="status"
		data-halo-stop-notice={notice}
	>
		{#if notice === 'sending'}
			<span>{$i18n.t('Waiting for stop confirmation…')}</span>
		{:else}
			<span>{$i18n.t('Stop not confirmed. The reply may still be running.')}</span>
			<button
				type="button"
				class="font-medium text-gray-900 hover:underline dark:text-white"
				on:click={() => onRetry()}>{$i18n.t('Retry')}</button
			>
		{/if}
	</div>
{/if}
