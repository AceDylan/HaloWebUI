<script lang="ts">
	import '$lib/components/teams/teams.css';
	import './starcore.css';
	import ModeEmblem from '$lib/components/scifi/ModeEmblem.svelte';
	import ModeFlow from '$lib/components/scifi/ModeFlow.svelte';
	import RunTelemetry from './RunTelemetry.svelte';
	import type { RunKind, TelemetryItem } from './run-model';

	/**
	 * The head of every mode page (精答 / 讨论 / 协作 / 生图 / 视频 / 自动): a HUD eyebrow (the
	 * mode's code and one line of what it is), the holographic title, how the mode works
	 * (ModeFlow), an optional line of explanation, and a band of read-outs — only real figures
	 * (records, how many are under way), none when the page has none. The emblem stands in the
	 * head's own right-hand column, in the flow: it never covers what is below it, and it shows
	 * only on a wide screen with the sci-fi layer on.
	 */
	export let mode: 'auto' | 'answer' | 'discuss' | 'teams' | 'images' | 'videos';
	/** The hue its read-outs take. */
	export let kind: RunKind = 'answer';
	/** The eyebrow's code (Halo Precision) and the line after it (按问题挑助手). */
	export let code = '';
	export let tagline = '';
	export let title = '';
	export let steps: string[] = [];
	export let flowLabel = '流程';
	export let description = '';
	export let stats: TelemetryItem[] = [];

	$: shownStats = stats.filter((s) => s && s.value !== '' && s.value !== null && s.value !== undefined);
</script>

<div class="sc-hero-wrap" data-teams-ui data-sc-kind={kind}>
	<header class="sc-hero halo-mode-hero tm-rise" data-mode-hero={mode} {...$$restProps}>
		<div class="sc-hero-main">
			<div class="sc-hero-eyebrow">
				<span class="tm-eyebrow halo-mode-eyebrow">{code}</span>
				{#if tagline}
					<span class="sc-hero-sep" aria-hidden="true" />
					<span class="sc-hero-tagline">{tagline}</span>
				{/if}
				<slot name="eyebrow" />
			</div>
			<h2 class="halo-mode-title tm-display sc-hero-title">{title}</h2>
			{#if steps.length}
				<div class="sc-hero-flow"><ModeFlow {steps} label={flowLabel} /></div>
			{/if}
			{#if description}
				<p class="sc-hero-desc">{description}</p>
			{/if}
			<slot />
			{#if shownStats.length}
				<div class="sc-hero-stats" data-mode-hero-stats><RunTelemetry items={shownStats} label="{title}的读数" /></div>
			{/if}
		</div>
		<div class="sc-hero-emblem" aria-hidden="true" data-mode-hero-emblem><ModeEmblem {mode} stats={[]} /></div>
	</header>
</div>
