<script lang="ts">
	import { createEventDispatcher } from 'svelte';

	import './deck.css';
	import { runnerLabel, type AvatarKind } from '../model';
	import CrewFace from './CrewFace.svelte';
	import { crewTone, runLine } from './deck';

	/**
	 * 乘组卡: one agent of the team — its role's face in the ring that says its state (at work,
	 * waiting for you, failed, queued, done), the engine running it, who runs it on what
	 * (「codex · gpt-5.5 (xhigh)」), and the one line of what it is doing now. A runner switched
	 * away from the chosen one says so (and why, on hover). Nothing is shown for what is not
	 * known — no placeholders. `interactive`: the card is a button (the workbench's member filter);
	 * `inspectable` adds the way to its details.
	 */
	export let name: string;
	export let role = '';
	export let kind: AvatarKind = 'generic';
	/** The raw status (running / waiting_user / failed / waiting_deps / done …). */
	export let status: string | null = null;
	/** The runner doing its work now, and the one picked for it (they differ after a switch). */
	export let runner: string | null | undefined = null;
	export let chosen: string | null | undefined = null;
	export let model: string | null | undefined = '';
	export let effort: string | null | undefined = '';
	export let switchReason = '';
	/** model / effort are what the step is set to — it has not run on them yet */
	export let planned = false;
	/** a /work step set to pause and ask (not switch) when its runner cannot work */
	export let pause = false;
	/** it stopped with no runner it may use: waiting for you to pick one (needs you) */
	export let needsRunner = false;
	/** What it is doing now (its latest activity, 等 #T3 完成, 已完成 …). */
	export let now = '';
	/** How long it has been at it (a running clock), mono at the end of the line. */
	export let clock = '';
	export let emoji = '';
	export let picked = false;
	export let interactive = false;
	export let inspectable = false;
	/** Attributes on the card's button (data-filter-member …). */
	export let hitAttrs: Record<string, string | boolean | undefined> = {};
	export let size = 34;
	/** Its state shows on the face only, the card stays unlit (the lead coordinating while the
	 *  members work: one thing glows at a time). */
	export let quiet = false;

	const dispatch = createEventDispatcher<{ select: string; inspect: string }>();

	$: tone = needsRunner ? 'user' : crewTone(status);
	$: frame = quiet && (tone === 'run' || tone === 'user') ? 'idle' : tone;
	$: moved = !!chosen && !!runner && chosen !== runner;
	$: run = runLine(runner, model, effort);
	$: mark = frame === 'run' ? '›' : frame === 'user' ? '?' : frame === 'fail' ? '!' : '';
	$: title = [
		`${name}${role ? `（${role}）` : ''}`,
		runner ? `由 ${runnerLabel(runner)} 执行` : '',
		moved ? `原定 ${runnerLabel(chosen)}${switchReason ? `：${switchReason}` : ''}` : '',
		needsRunner ? `停下等你换执行来源${switchReason ? `：${switchReason}` : ''}` : '',
		run && planned ? `设定 ${run}（还没运行）` : '',
		pause ? '不可用时暂停问你' : '',
		now
	]
		.filter(Boolean)
		.join(' · ');
</script>

<div
	class="dk-crew-card"
	data-tone={frame}
	data-picked={picked || undefined}
	data-inspectable={inspectable || undefined}
	data-crew={name}
>
	{#if interactive}
		<button
			type="button"
			class="dk-crew-hit"
			aria-pressed={picked}
			{title}
			on:click={() => dispatch('select', name)}
			{...hitAttrs}><CrewFace {name} {role} {kind} {status} {size} {runner} {emoji} {run} {moved} {planned} {pause} {needsRunner} {now} {mark} {clock} tone={frame} /></button
		>
	{:else}
		<div class="dk-crew-hit" {title} {...hitAttrs}>
			<CrewFace {name} {role} {kind} {status} {size} {runner} {emoji} {run} {moved} {planned} {pause} {needsRunner} {now} {mark} {clock} tone={frame} />
		</div>
	{/if}
	{#if inspectable}
		<button
			type="button"
			class="dk-crew-more"
			aria-label="查看 {name} 详情"
			title="打开 {name} 的详情与留言"
			on:click={() => dispatch('inspect', name)}
			data-inspect-member={name}
			><svg class="size-3.5" viewBox="0 0 16 16" fill="none" aria-hidden="true"
				><circle cx="8" cy="8" r="5.6" stroke="currentColor" stroke-width="1.3" /><path
					d="M8 7.3v3.4M8 5.1v.4"
					stroke="currentColor"
					stroke-width="1.5"
					stroke-linecap="round"
				/></svg
			></button
		>
	{/if}
</div>
