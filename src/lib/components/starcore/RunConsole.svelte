<script lang="ts">
	import '$lib/components/teams/teams.css';
	import './starcore.css';
	import { onDestroy } from 'svelte';
	import { slide } from 'svelte/transition';
	import { launch } from '$lib/components/orbit/launch';
	import { fightFolded, foldFight } from '$lib/components/orbit/fight-fold';
	import type { Player } from '$lib/components/orbit/mode-fight';
	import { playOn } from '$lib/components/orbit/on';
	import { calm } from '$lib/components/orbit/ui';
	import { user } from '$lib/stores';
	import RunRail from './RunRail.svelte';
	import RunSigil from './RunSigil.svelte';
	import RunTelemetry from './RunTelemetry.svelte';
	import { KIND_CODE, type RunKind, type RunStep, type RunTone, type TelemetryItem } from './run-model';

	/**
	 * 星核执行舱: one run of any mode, the same on its page (variant page) and as its card in a chat
	 * (variant card) — only the size follows the room it has (container queries, not the screen).
	 * Head: the mode's sigil, a HUD eyebrow (mode code · record id · …), the title with its status,
	 * the facts and the way to the other entry (slot aside). Then the rail, the read-outs, the body
	 * (default slot: the answer streaming, the seats …), the controls (slot actions) and the result
	 * (slot foot). Keeps the .wb-shell classes and data-wb-kind the other chat cards use.
	 */
	export let kind: RunKind;
	export let variant: 'card' | 'page' = 'card';
	/** The record's short id (#f515e9). */
	export let code = '';
	/** More eyebrow parts after the id (追问 1, 3 分钟前). */
	export let eyebrow: string[] = [];
	export let title = '';
	export let steps: RunStep[] = [];
	export let tone: RunTone = 'moving';
	export let telemetry: TelemetryItem[] = [];
	/** Working: the edge lights up (and moves, for a fine pointer only). */
	export let live = false;
	export let railLabel = '进度';
	export let railHook: string | null = null;
	export let railAttrs: Record<string, string | boolean | undefined> = {};
	/** Attributes on the part with the rail, read-outs, body and controls (a card's hooks). */
	export let stageAttrs: Record<string, string | boolean | undefined> = {};
	/** Folded: the head and the rail's one-line summary only. */
	export let compact = false;
	export let sigilState: 'idle' | 'live' | 'done' | 'failed' | null = null;
	/** The rail as its one-line summary whatever the width (a finished image reply). */
	export let dense = false;
	/** Let the status (and badges) wrap under a long title instead of squeezing it. */
	export let wrapTitle = false;
	/** The models at work, for the fight: each stands there as its partner. */
	export let cast: readonly Player[] = [];
	/** What the fight goes by where the console has no rail of its own (the card of a team). */
	export let fightSteps: RunStep[] | null = null;
	let className = '';
	export { className as class };

	$: showPortWait = live && !compact && $playOn && Boolean($user?.id);
	// with 游戏点缀 a run at work is a fight; its rail stays for whoever does not see the picture
	let ModeBattle: typeof import('$lib/components/orbit/ModeBattle.svelte').default | null = null;
	$: if (showPortWait && !ModeBattle)
		void import('$lib/components/orbit/ModeBattle.svelte')
			.then((m) => (ModeBattle = m.default))
			.catch(() => {}); // an old page after an update: the rail, as before
	$: foes = fightSteps ?? steps;
	$: canFight = !compact && $playOn && foes.length > 0 && !$fightFolded && Boolean(ModeBattle);
	$: fighting = showPortWait && canFight && !dense;
	// seen to the end, the last foe falls and the chest drops before the scene makes room
	const ENDING_MS = 2800;
	let ending = false;
	let fought = false;
	let endTimer: ReturnType<typeof setTimeout> | null = null;
	const finish = (at: boolean, next: RunTone) => {
		if (at) ending = false;
		else if (fought && (next === 'done' || next === 'arriving')) {
			ending = true;
			if (endTimer) clearTimeout(endTimer);
			endTimer = setTimeout(() => (ending = false), ENDING_MS);
		}
		fought = at;
	};
	$: finish(fighting, tone);
	$: fights = fighting || (ending && canFight);
	$: sigil =
		sigilState ??
		(live ? 'live' : tone === 'done' || tone === 'arriving' ? 'done' : tone === 'attention' ? 'failed' : 'idle');

	// The scan line plays only when this console saw the run finish: a card opened on a run done
	// long ago (and the dozens of them in a long chat) stays still.
	let seenTone: RunTone | null = null;
	let scanning = false;
	let scanTimer: ReturnType<typeof setTimeout> | null = null;
	const watch = (next: RunTone) => {
		if (seenTone === 'moving' && (next === 'done' || next === 'arriving')) {
			scanning = true;
			if (scanTimer) clearTimeout(scanTimer);
			scanTimer = setTimeout(() => (scanning = false), 900);
		}
		seenTone = next;
	};
	$: watch(tone);
	onDestroy(() => {
		if (scanTimer) clearTimeout(scanTimer);
		if (endTimer) clearTimeout(endTimer);
	});
</script>

<section
	class="wb-shell sc-console {className}"
	data-wb-kind={kind}
	data-sc-kind={kind}
	data-sc-variant={variant}
	data-sc-tone={tone}
	data-sc-live={live || undefined}
	data-sc-compact={compact || undefined}
	{...$$restProps}
>
	<span class="sc-edge" aria-hidden="true"><i /></span>
	{#if scanning}<span class="sc-scan" aria-hidden="true" data-sc-scan><i /></span>{/if}
	<header class="wb-shell-head sc-head">
		<span class="sc-head-sigil">
			<slot name="sigil"><RunSigil {kind} state={sigil} size={variant === 'page' ? 46 : 34} /></slot>
		</span>
		<!-- spaces between the parts (not laid out: the row is a flex box) keep its text readable -->
		<p class="sc-eyebrow" data-sc-eyebrow>
			<span class="sc-code">{KIND_CODE[kind]}</span>{#if code}{' '}<span class="sc-sep" aria-hidden="true">·</span
				>{' '}<span class="sc-id">{code}</span>{/if}{#each eyebrow.filter(Boolean) as part}{' '}<span class="sc-part"
					><span class="sc-sep" aria-hidden="true">·</span>{' '}<span class="sc-extra">{part}</span></span
				>{/each}
		</p>
		<div class="sc-head-main">
			<div class="sc-title-row" data-wrap={wrapTitle || undefined}>
				<slot name="title"><span class="sc-title" title={title}>{title}</span></slot>
				{#if $$slots.status}<span class="sc-status"><slot name="status" /></span>{/if}
			</div>
			<slot name="facts" />
		</div>
		{#if $$slots.aside}<div class="sc-aside"><slot name="aside" /></div>{/if}
	</header>
	{#if steps.length || telemetry.length || $$slots.default || $$slots.actions || showPortWait}
		<div class="sc-stage" data-tone={tone} data-live={live ? 'true' : undefined} data-fight={fights || undefined} {...stageAttrs}>
			{#if fights}
				<div out:slide|local={{ duration: calm() ? 0 : 260 }}>
					<svelte:component this={ModeBattle} {kind} seed={`${kind}:${code || title}`} steps={foes} {telemetry} {tone} {cast} label={title} />
				</div>
			{/if}
			{#if steps.length}
				<div class:sr-only={fights} class="sc-rail-slot">
					<RunRail {steps} {tone} {kind} size={variant} label={railLabel} hook={railHook} listAttrs={railAttrs} dense={compact || dense} />
				</div>
			{/if}
			{#if !compact}
				{#if telemetry.length}<RunTelemetry items={telemetry} />{/if}
				<slot />
				{#if $$slots.actions || showPortWait}
					<div class="sc-actions" data-sc-actions>
						{#if showPortWait}
							<button
								type="button"
								class="tm-btn-ghost sc-port-wait"
								data-halo-wait-port={kind}
								title="边等边去星港玩一会儿，跑完或等你确认会自动叫你回来"
								on:click={() => void launch('port')}
							>
								<svg class="size-3.5 shrink-0" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
									<path d="M10 3.2c2.3 1.7 3.3 4.3 3.1 7.3l1.9 2.4-3 .6h-4l-3-.6 1.9-2.4C6.7 7.5 7.7 4.9 10 3.2Zm-1.5 12.3L10 17l1.5-1.5" stroke-linecap="round" stroke-linejoin="round" />
									<circle cx="10" cy="8.3" r="1.3" fill="currentColor" stroke="none" />
								</svg>
								<span>边等边去星港</span>
							</button>
							{#if $fightFolded && foes.length && !dense}
								<button type="button" class="tm-btn-ghost" data-halo-battle-unfold on:click={() => foldFight(false)}>展开战斗</button>
							{/if}
						{/if}
						<slot name="actions" />
					</div>
				{/if}
			{/if}
		</div>
	{/if}
	<slot name="foot" />
</section>
