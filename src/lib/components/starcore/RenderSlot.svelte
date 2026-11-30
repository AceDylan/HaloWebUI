<script lang="ts">
	import '$lib/components/teams/teams.css';
	import './starcore.css';
	import { getContext, onDestroy } from 'svelte';
	import { readable, type Readable } from 'svelte/store';
	import { translateWithDefault } from '$lib/i18n';

	/**
	 * One picture's place in a render (渲染舱): the projection chamber while it is drawn (a grid,
	 * a scan band for a fine pointer only, the seconds waited — text, not an animation), the picture
	 * once it is there (developing once, when this slot saw it arrive), or why it failed. The image
	 * studio and an image reply in a chat both draw their slots with this. Its actions (slot
	 * actions) show on hover / focus, and always on a touch screen.
	 */
	export let state: 'rendering' | 'ready' | 'failed' = 'rendering';
	/** 1-based: 「第 2 张」. */
	export let index = 1;
	/** width / height of the picture asked for (the chamber's shape); 4:5 when unknown. */
	export let ratio = 0.8;
	/** One picture alone keeps its own proportions once drawn. */
	export let natural = false;
	/** Seconds waited so far (a reading, ticking with the parent's clock). */
	export let waited: number | null = null;
	export let error = '';
	export let hint = '';
	/** Develop as it appears (a fresh result); otherwise only when this slot saw it arrive. */
	export let develop = false;

	const i18n = (getContext('i18n') as Readable<any> | undefined) ?? readable({ t: (key: string) => key });
	// {{n}} filled here too: a page without the app's i18n (a test, an embed) still reads right
	const tr = (zh: string, en: string, options: Record<string, any> = {}) =>
		translateWithDefault($i18n, zh, en, options).replace(/\{\{(\w+)\}\}/g, (_, key) => String(options[key] ?? ''));

	// rendering → ready while mounted: the picture develops once; one that was already there
	// when the chat opened stays still
	let seen = state;
	let developing = false;
	let timer: ReturnType<typeof setTimeout> | null = null;
	const play = () => {
		developing = true;
		if (timer) clearTimeout(timer);
		timer = setTimeout(() => (developing = false), 1400);
	};
	if (develop && state === 'ready') play();
	const watch = (next: typeof state) => {
		if (seen === 'rendering' && next === 'ready') play();
		seen = next;
	};
	$: watch(state);
	onDestroy(() => {
		if (timer) clearTimeout(timer);
	});
</script>

<div
	class="sc-slot"
	data-state={state}
	data-natural={natural && state === 'ready' ? 'true' : undefined}
	data-develop={developing || undefined}
	data-render-slot={index}
	style="--sc-ratio: {ratio}"
>
	{#if state === 'ready'}
		<div class="sc-slot-media"><slot /></div>
		<div class="sc-slot-actions" data-render-slot-actions><slot name="actions" /></div>
	{:else if state === 'failed'}
		<div class="sc-slot-failed" role="group" aria-label={tr('第 {{index}} 张没生成', 'Image {{index}} failed', { index })}>
			<p class="sc-slot-failed-title">
				<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"
					><circle cx="8" cy="8" r="6.2" stroke="currentColor" stroke-width="1.5" /><path
						d="M8 4.8v3.6M8 10.9v.1"
						stroke="currentColor"
						stroke-width="1.6"
						stroke-linecap="round"
					/></svg
				>{tr('生成失败', 'Failed')}
			</p>
			{#if error}<p class="sc-slot-error" data-render-slot-error>{error}</p>{/if}
			{#if hint}<p class="sc-slot-hint">{hint}</p>{/if}
			<slot name="retry" />
			<p class="sc-slot-index">{tr('第 {{index}} 张', 'Image {{index}}', { index })}</p>
		</div>
	{:else}
		<div class="sc-slot-chamber" aria-busy="true">
			<span class="sc-slot-scan" aria-hidden="true"><i /></span>
			<div class="sc-slot-readout">
				<span class="sc-slot-hud" aria-hidden="true">RENDERING</span>
				<span class="sc-slot-label">{tr('渲染中', 'Rendering')}</span>
				<span class="sc-slot-sub"
					>{tr('第 {{index}} 张', 'Image {{index}}', { index })}{#if waited !== null}<span class="sc-mono">
							· {tr('已等 {{seconds}}s', 'waited {{seconds}}s', { seconds: Math.max(0, Math.floor(waited)) })}</span
						>{/if}</span
				>
			</div>
		</div>
	{/if}
</div>
