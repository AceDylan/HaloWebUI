<script lang="ts">
	import { getContext, onDestroy } from 'svelte';
	import type { Readable } from 'svelte/store';
	import type { i18n as I18n } from 'i18next';
	import { Volume2, VolumeX } from 'lucide-svelte';
	import { speechState, stopSpeech, toggleSpeech } from '$lib/utils/speech-player';

	export let speechId: string;
	export let content: string = '';
	export let model: string | undefined = undefined;
	export let id: string | undefined = undefined;
	export let className: string = '';
	export let iconOnly: boolean = false;
	export let iconClassName: string = 'size-4';
	export let disabled: boolean = false;
	export let auto: boolean = false;
	export let onEnded: (() => void) | undefined = undefined;

	const i18n = getContext<Readable<I18n> | undefined>('i18n');

	$: translator = i18n ? $i18n : undefined;
	const tr = (t: I18n | undefined, zhKey: string, enDefault: string) => {
		if (!t) return zhKey;
		const lang = `${t.resolvedLanguage ?? t.language ?? ''}`.trim();
		const fallback = lang && !lang.startsWith('zh') ? enDefault : zhKey;
		const translated = t.t(zhKey, { defaultValue: fallback });
		return translated || fallback;
	};

	$: isActive = $speechState.id === speechId;
	$: status = isActive ? $speechState.status : 'idle';
	$: label =
		status === 'loading'
			? tr(translator, '取消合成', 'Cancel speech synthesis')
			: status === 'playing'
				? tr(translator, '停止朗读', 'Stop reading aloud')
				: tr(translator, '朗读', 'Read aloud');
	$: buttonText =
		status === 'loading'
			? tr(translator, '合成中', 'Synthesizing')
			: status === 'playing'
				? tr(translator, '停止', 'Stop')
				: tr(translator, '朗读', 'Read aloud');

	const handleClick = () => {
		if (disabled) return;
		void toggleSpeech({
			id: speechId,
			content,
			model,
			auto,
			onEnded
		});
	};

	onDestroy(() => {
		stopSpeech(speechId);
	});
</script>

<button
	{id}
	type="button"
	class={className}
	{disabled}
	aria-label={label}
	aria-pressed={status !== 'idle'}
	aria-busy={status === 'loading'}
	title={label}
	data-halo-speak-button
	data-speech-state={status}
	on:click={handleClick}
>
	{#if status === 'loading'}
		<span class="halo-speak-loader {iconClassName}" aria-hidden="true" />
	{:else if status === 'playing'}
		<VolumeX class={iconClassName} strokeWidth={2} aria-hidden="true" />
	{:else}
		<Volume2 class={iconClassName} strokeWidth={2} aria-hidden="true" />
	{/if}
	{#if !iconOnly}
		<span>{buttonText}</span>
	{/if}
</button>

<style>
	.halo-speak-loader {
		display: inline-block;
		flex-shrink: 0;
		border-radius: 9999px;
		border: 2px solid currentColor;
		border-right-color: transparent;
		animation: halo-speak-spin 0.8s linear infinite;
	}

	@keyframes halo-speak-spin {
		to {
			transform: rotate(360deg);
		}
	}

	/* Disable continuous animation on touch / Fold6 / narrow screens / reduced motion. */
	@media (prefers-reduced-motion: reduce), (max-width: 767px), (hover: none) and (pointer: coarse) {
		.halo-speak-loader {
			animation: none;
			border-style: dotted;
			border-right-color: currentColor;
		}
	}
</style>
