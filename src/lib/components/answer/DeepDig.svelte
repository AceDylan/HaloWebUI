<script lang="ts">
	// 补查没查清的: what a finished 深度研究 could not fully answer, each question with a button to look
	// into it again. Works the same with 游戏点缀 off; the star map over it is only how it looks.
	import { createEventDispatcher } from 'svelte';
	import type { AnswerRun, DeepDig, DeepQuestion, DeepResearch } from '$lib/apis/answers';
	import { playOn } from '$lib/components/orbit/on';
	import { digResult, digStep, openQuestions, questionTitle } from './model';

	export let run: AnswerRun;
	export let deep: DeepResearch;
	export let owner = '';
	export let busy = false;
	/** the report has a section of its own for this question */
	export let hasSection: (q: DeepQuestion) => unknown = () => false;

	const dispatch = createEventDispatcher<{ dig: string; stop: void; show: DeepQuestion }>();

	$: open = openQuestions(deep);
	$: dig = (deep.dig ?? null) as DeepDig | null;
	$: digging = dig?.status === 'running';
	$: last = dig && !digging ? deep.questions.find((q) => q.id === dig?.q) : undefined;
	$: most = deep.limits.digs ?? 0;
	$: changed = deep.digs?.length ?? 0;
	// made from the report as it was before: the card went away with it, the picture stays
	$: stale = !changed || digging
		? ''
		: [
				deep.digs?.[changed - 1]?.card && !run.card ? '之前的卡片写的是旧内容，已经收起，可以重新生成' : '',
				run.illustration?.status === 'ready' && (run.illustration.endedAt ?? 0) < (deep.digs?.[changed - 1]?.at ?? 0) ? '配图是补查之前画的，可以在图下点重画' : ''
			]
				.filter(Boolean)
				.join('；');
</script>

{#if open.length || changed}
	<section class="tm-card dig" data-deep-dig>
		{#if $playOn}
			{#await import('$lib/components/orbit/StarMap.svelte') then { default: StarMap }}
				<StarMap questions={deep.questions} {dig} digs={deep.digs ?? []} runId={run.id} {owner} />
			{:catch}<!-- an old page after an update -->{/await}
		{/if}
		<header>
			<b>{open.length ? `还有 ${open.length} 题没查清` : '每一题都查清了'}</b>
			{#if open.length}
				<small>补查一题最多再搜 {deep.limits.dig_searches} 次、读 {deep.limits.dig_sources} 页，只重写这一节和结论</small>
			{/if}
		</header>
		{#if last && dig}
			<p class="told" class:bad={dig.status === 'error'} aria-live="polite" data-deep-dig-result={dig.status}>
				<span>「{questionTitle(last)}」{digResult(dig)}</span>
				{#if dig.added && hasSection(last)}
					<button type="button" on:click={() => last && dispatch('show', last)} data-deep-dig-show>看这一节</button>
				{/if}
			</p>
		{/if}
		{#if stale}<p class="stale" data-deep-dig-stale>{stale}</p>{/if}
		{#if open.length}
			<ul>
				{#each open as q (q.id)}
					{@const mine = digging && dig?.q === q.id}
					<li data-deep-dig-row={q.id}>
						<div>
							<b>{questionTitle(q)}</b>
							{#if mine && dig}
								<p class="now" aria-live="polite" data-deep-dig-now><i aria-hidden="true" />{digStep(dig)}</p>
							{:else}
								<p>{q.missing.length ? `还差：${q.missing.join('；')}` : '没查到可用的网页'}</p>
							{/if}
						</div>
						{#if mine}
							<button type="button" class="tm-btn-ghost" disabled={busy} on:click={() => dispatch('stop')} data-deep-dig-stop>停止</button>
						{:else if (q.digs ?? 0) < most}
							<button type="button" class="tm-btn-ghost" disabled={busy || digging} on:click={() => dispatch('dig', q.id)} data-deep-dig-start>补查这一题</button>
						{:else}
							<small class="spent">补查过 {q.digs} 次了</small>
						{/if}
					</li>
				{/each}
			</ul>
		{/if}
	</section>
{/if}

<style>
	.dig {
		display: flex;
		flex-direction: column;
		gap: 10px;
		padding: 14px 16px;
	}
	header {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: 2px 10px;
	}
	header b {
		font-size: 14px;
		font-weight: 650;
	}
	small,
	p {
		margin: 0;
		font-size: 12.5px;
		line-height: 1.55;
	}
	small,
	li p,
	.stale {
		color: var(--color-gray-500);
	}
	ul {
		display: flex;
		flex-direction: column;
		margin: 0;
		padding: 0;
		list-style: none;
	}
	li {
		display: flex;
		align-items: center;
		gap: 12px;
		padding: 10px 0;
		border-top: 1px solid hsl(var(--tm-line));
	}
	li:last-child {
		padding-bottom: 0;
	}
	li > div {
		min-width: 0;
		flex: 1;
	}
	li b {
		display: block;
		font-size: 13.5px;
		font-weight: 600;
		line-height: 1.45;
	}
	li p,
	.told span {
		overflow-wrap: anywhere;
	}
	li button {
		min-height: 40px;
		flex: none;
		white-space: nowrap;
	}
	.spent {
		flex: none;
	}
	.now {
		display: flex;
		align-items: baseline;
		gap: 7px;
	}
	.now i {
		width: 10px;
		height: 10px;
		flex: none;
		border: 2px solid currentColor;
		border-right-color: transparent;
		border-radius: 50%;
		transform: translateY(1px);
		animation: spin 1s linear infinite;
	}
	.told {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 2px 12px;
		padding: 8px 12px;
		border-radius: 12px;
		background: rgb(107 114 128 / 0.09);
	}
	.told.bad {
		background: rgb(239 68 68 / 0.1);
	}
	.told button {
		min-height: 40px;
		margin: -8px 0;
		text-decoration: underline;
		text-underline-offset: 3px;
	}
	@keyframes spin {
		to {
			transform: translateY(1px) rotate(360deg);
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.now i {
			animation: none;
		}
	}
</style>
