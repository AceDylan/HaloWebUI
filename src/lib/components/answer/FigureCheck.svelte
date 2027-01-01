<script lang="ts">
	/**
	 * 核对数字: every cited sentence with a figure, held by the program against the excerpts of the
	 * pages it cites. Says how many were not found, never that they are wrong; no model is asked.
	 */
	import { onMount } from 'svelte';
	import { getAnswerExcerpts } from '$lib/apis/answers';
	import type { ResearchSource } from '$lib/apis/discussions';
	import { domainOf } from '$lib/components/discuss/model';
	import { figureGaps, figureRequest } from './source-check';
	import { putInChat } from './to-chat';

	export let content: string;
	export let sources: ResearchSource[];
	export let chatId: string;
	export let owner = '';
	/** 深度研究: the page has only the start of each excerpt */
	export let fetchMore = false;

	/** fewer say nothing about an answer */
	const ENOUGH = 3;
	let more: Record<string, string> | null = fetchMore ? null : {};
	let open = false;

	onMount(() => {
		if (!fetchMore) return;
		void getAnswerExcerpts(localStorage.token, chatId)
			.then(({ excerpts }) => (more = excerpts ?? {}))
			// without them every other figure would look lost: say nothing
			.catch(() => {});
	});
	$: found = more ? figureGaps(content, sources, more) : { held: 0, gaps: [] };
</script>

{#if found.gaps.length || found.held >= ENOUGH}
	<section class="figures" data-answer-figures={found.gaps.length}>
		{#if !found.gaps.length}
			<p>带出处的 {found.held} 句数字，都能在网页摘录里找到。</p>
		{:else}
			<button type="button" class="head" aria-expanded={open} on:click={() => (open = !open)} data-answer-figures-open>
				<span>带出处的 {found.held} 句数字里，<b>有 {found.gaps.length} 句在摘录里没找到</b></span>
				<em>{open ? '收起' : '逐句看'}</em>
			</button>
			{#if open}
				<ol>
					{#each found.gaps as gap (gap.text)}
						<li>
							<p>{gap.text}</p>
							<small>没找到 <b>{gap.figures.join('、')}</b>{#each gap.sources as source (source.n)}{' · '}<a href={source.url} target="_blank" rel="noopener noreferrer">[{source.n}] {source.title || domainOf(source.url)}</a>{/each}</small>
						</li>
					{/each}
				</ol>
				<p class="note">摘录不是全文，也可能是它自己算出来的，所以只说没找到。要紧的点开网页看一眼，或交给它说清楚。</p>
				{#if owner}<button type="button" class="dc-chip min-h-10" on:click={() => putInChat(chatId, owner, figureRequest(found.gaps))} data-answer-figures-chat>带去对话里让它说清</button>{/if}
			{/if}
		{/if}
	</section>
{/if}

<style>
	.figures {
		margin-top: 14px;
		padding-top: 10px;
		border-top: 1px solid hsl(var(--tm-line));
		font-size: 12.5px;
		line-height: 1.55;
	}
	p {
		margin: 0;
	}
	.figures > p,
	small {
		color: var(--color-gray-500);
	}
	.head {
		display: flex;
		width: 100%;
		min-height: 40px;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		text-align: left;
	}
	.head span {
		min-width: 0;
	}
	em {
		flex: none;
		color: var(--color-gray-500);
		font-style: normal;
	}
	b {
		font-weight: 650;
	}
	ol {
		display: grid;
		gap: 10px;
		margin: 4px 0 10px;
		padding: 0;
		list-style: none;
	}
	li {
		padding-left: 10px;
		border-left: 2px solid rgb(245 158 11 / 0.55);
	}
	li p {
		font-size: 13px;
		overflow-wrap: anywhere;
	}
	small {
		display: block;
		font-size: 12px;
		overflow-wrap: anywhere;
	}
	small b {
		color: hsl(var(--tm-ink));
	}
	small a {
		text-decoration: underline;
		text-underline-offset: 2px;
	}
	.note {
		margin-bottom: 8px;
	}
</style>
