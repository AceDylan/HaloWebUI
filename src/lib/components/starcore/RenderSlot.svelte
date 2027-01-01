<script lang="ts">
	import '$lib/components/teams/teams.css';
	import './starcore.css';
	import { createEventDispatcher, getContext, onDestroy } from 'svelte';
	import { readable, type Readable } from 'svelte/store';
	import { translateWithDefault } from '$lib/i18n';
	import { playOn } from '$lib/components/orbit/on';
	import { artUrl } from '$lib/components/orbit/art';
	import { darkroomStage } from '$lib/components/orbit/darkroom';
	import { save } from '$lib/components/orbit/save';
	import { play as playSfx, setMuted } from '$lib/components/orbit/sfx';

	/**
	 * One picture's place in a render (渲染舱): when 游戏点缀 is on, waiting becomes a starry
	 * darkroom chamber showing real elapsed stages, and fresh arrivals reveal cleanly (or stay
	 * face-down as a starry card when the user opts into manual flipCover).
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
	/** Opt-in darkroom blind-card cover: when true, newly rendered images start face-down until tapped. */
	export let flipCover = false;
	/** Monotonic signal from RenderBay to reveal all covered cards at once. */
	export let revealNonce = 0;

	const dispatch = createEventDispatcher<{ coverChange: boolean }>();

	const i18n = (getContext('i18n') as Readable<{ t: (key: string) => string }> | undefined) ?? readable({ t: (key: string) => key });
	const tr = (zh: string, en: string, options: Record<string, unknown> = {}) =>
		translateWithDefault($i18n, zh, en, options).replace(/\{\{(\w+)\}\}/g, (_, key) => String(options[key] ?? ''));

	// rendering → ready while mounted: the picture develops once; one that was already there
	// when the chat opened stays still
	let seen = state;
	let developing = false;
	let covered = false;
	let timer: ReturnType<typeof setTimeout> | null = null;

	const setCovered = (next: boolean) => {
		if (covered === next) return;
		covered = next;
		dispatch('coverChange', covered);
	};

	const triggerDevelop = (sound = false) => {
		developing = true;
		if (timer) clearTimeout(timer);
		timer = setTimeout(() => (developing = false), 1400);
		if (sound && $playOn) {
			try {
				setMuted($save.pref.mute === true);
				playSfx('snap');
			} catch {
				// Audio unavailable in headless tests
			}
		}
	};

	if (develop && state === 'ready') {
		if ($playOn && flipCover) {
			covered = true;
			dispatch('coverChange', true);
		} else {
			triggerDevelop(false);
		}
	}

	const watch = (next: typeof state) => {
		if (seen === 'rendering' && next === 'ready') {
			if ($playOn && flipCover) {
				setCovered(true);
			} else {
				triggerDevelop(true);
			}
		} else if (next !== 'ready') {
			setCovered(false);
		}
		seen = next;
	};
	$: watch(state);

	let lastRevealNonce = revealNonce;
	$: if (revealNonce !== lastRevealNonce) {
		lastRevealNonce = revealNonce;
		if (covered) {
			setCovered(false);
			triggerDevelop(false);
		}
	}

	// If the user turns off flipCover or 游戏点缀 while cards are face-down, reveal them immediately.
	$: if (covered && (!flipCover || !$playOn)) {
		setCovered(false);
		triggerDevelop(false);
	}

	function flipOpen() {
		if (!covered) return;
		setCovered(false);
		triggerDevelop(true);
	}

	$: stage = darkroomStage(waited);

	onDestroy(() => {
		if (timer) clearTimeout(timer);
		if (covered) dispatch('coverChange', false);
	});
</script>

<div
	class="sc-slot"
	data-state={state}
	data-natural={natural && state === 'ready' && !covered ? 'true' : undefined}
	data-develop={developing || undefined}
	data-darkroom={$playOn && (state === 'rendering' || covered || developing) ? 'true' : undefined}
	data-render-slot={index}
	style="--sc-ratio: {ratio}"
>
	{#if state === 'ready'}
		{#if covered}
			<button
				type="button"
				class="darkroom-card"
				data-darkroom-card-back={index}
				aria-label={`第 ${index} 张冲印好了，点击翻开查看`}
				on:click={flipOpen}
			>
				<span
					class="darkroom-card-icon"
					aria-hidden="true"
					style:background-image={`url(${artUrl('icon-star')})`}
				/>
				<span class="darkroom-card-title">第 {index} 张冲印好了</span>
				<span class="darkroom-card-cta">点我翻开</span>
			</button>
		{:else}
			<div class="sc-slot-media"><slot /></div>
			<div class="sc-slot-actions" data-render-slot-actions><slot name="actions" /></div>
		{/if}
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
	{:else if $playOn}
		<div class="sc-slot-chamber darkroom-chamber" aria-busy="true" data-darkroom-chamber={index}>
			<div class="darkroom-readout">
				<span
					class="darkroom-icon"
					aria-hidden="true"
					style:background-image={`url(${artUrl(stage.icon)})`}
				/>
				<span class="darkroom-badge">暗房显影 · {stage.phase}</span>
				<span class="darkroom-caption">{stage.caption}</span>
				<span class="darkroom-sub"
					>{tr('第 {{index}} 张', 'Image {{index}}', { index })}{#if waited !== null}<span class="sc-mono">
							· {tr('已等 {{seconds}}s', 'waited {{seconds}}s', { seconds: Math.max(0, Math.floor(waited)) })}</span
						>{/if}</span
				>
			</div>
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

<style>
	.darkroom-chamber,
	.darkroom-card {
		display: flex;
		width: 100%;
		height: 100%;
		min-height: 180px;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 8px;
		padding: 18px 14px;
		background:
			radial-gradient(1.3px 1.3px at 18% 24%, rgba(255, 255, 255, 0.72), transparent),
			radial-gradient(1.2px 1.2px at 78% 28%, rgba(255, 233, 168, 0.7), transparent),
			radial-gradient(1.2px 1.2px at 30% 78%, rgba(207, 231, 255, 0.65), transparent),
			linear-gradient(155deg, #2d1b54 0%, #1a1135 60%, #152b47 100%);
		color: #f4ecff;
		text-align: center;
	}
	.darkroom-readout {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 6px;
	}
	.darkroom-icon,
	.darkroom-card-icon {
		display: block;
		width: 44px;
		height: 44px;
		background-position: center;
		background-repeat: no-repeat;
		background-size: contain;
	}
	.darkroom-badge {
		padding: 2px 10px;
		border-radius: 999px;
		background: rgba(255, 200, 61, 0.18);
		box-shadow: inset 0 0 0 1px rgba(255, 200, 61, 0.45);
		color: #ffe08a;
		font-size: 11.5px;
		font-weight: 700;
	}
	.darkroom-caption {
		font-size: 12.5px;
		color: #e6ddff;
		line-height: 1.45;
	}
	.darkroom-sub {
		font-size: 11.5px;
		color: #bfb0e0;
		font-variant-numeric: tabular-nums;
	}
	.darkroom-card {
		border: 2px dashed rgba(255, 200, 61, 0.65);
		border-radius: inherit;
		cursor: pointer;
		transition: transform 0.18s ease, background 0.18s ease;
	}
	.darkroom-card:hover {
		transform: translateY(-2px);
	}
	.darkroom-card-title {
		font-size: 14px;
		font-weight: 800;
		color: #fff6d9;
	}
	.darkroom-card-cta {
		padding: 5px 14px;
		border-radius: 999px;
		background: #ffc83d;
		box-shadow: inset 0 0 0 2px #2a1440;
		color: #2a1440;
		font-size: 12.5px;
		font-weight: 800;
	}
	@media (prefers-reduced-motion: reduce) {
		.darkroom-card {
			transition: none;
		}
		.darkroom-card:hover {
			transform: none;
		}
	}
</style>
