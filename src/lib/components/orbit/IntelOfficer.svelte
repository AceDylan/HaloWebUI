<script lang="ts">
	// 精答情报官揭晓卡: shown below a finished AnswerDesk reply when 游戏点缀 is on and web sources
	// exist. Reveals how many of the user's tagged sources were actually cited, highlights multi-
	// source corroborated claims, and offers a one-tap follow-up prompt into the chat input.
	import { onMount } from 'svelte';
	import { putInChat } from '$lib/components/answer/to-chat';
	import { artUrl } from './art';
	import {
		buildIntelFollowup,
		claimIntelReward,
		evaluateIntel,
		INTEL_TAGS,
		type IntelPick,
		type IntelSourceLike
	} from './intel-officer';
	import { marked } from './perk';
	import { change, closeSave, openSave, save } from './save';
	import { buzz, play, setMuted } from './sfx';

	export let runKey: string;
	export let chatId: string;
	export let owner = '';
	export let picks: IntelPick[] = [];
	export let sources: IntelSourceLike[] = [];
	export let answerContent = '';

	let ready = false;
	let paid = 0;
	let claimedFor = '';

	$: result = evaluateIntel(picks, sources, answerContent);
	$: followup = buildIntelFollowup(result);
	$: alreadyMarked = marked($save, 'intel', runKey);

	onMount(() => {
		if (!owner) {
			ready = true;
			return;
		}
		void openSave(owner).finally(() => (ready = true));
		return () => closeSave(owner);
	});

	$: if (ready && owner && runKey && picks.length > 0 && claimedFor !== runKey) {
		claimedFor = runKey;
		if (!marked($save, 'intel', runKey)) {
			change((s) => {
				paid = claimIntelReward(s, runKey, result);
			});
			if (paid) {
				setMuted($save.pref.mute === true);
				play('coin');
				buzz(25);
			}
		}
	}

	function tagLabel(key: IntelPick['tag']) {
		const m = INTEL_TAGS.find((t) => t.key === key);
		return m ? `${m.icon} ${m.label}` : key;
	}

	function askFollowup() {
		if (!followup) return;
		putInChat(chatId, owner, followup);
	}
</script>

{#if picks.length > 0}
	<section class="intel not-prose halo-own-size" aria-label="精答情报官揭晓" data-halo-intel-reveal={runKey}>
		<header class="intel-head">
			<img src={artUrl('icon-orb')} alt="" />
			<div>
				<b>
					情报官复盘 · 你标的 {result.picks.length} 份资料有 {result.citedPickCount} 份被回答引用
					{#if paid}<em>+{paid} 星币</em>{:else if alreadyMarked}<small class="got">已入档案</small>{/if}
				</b>
				<small>
					全篇共引用 {result.totalCitedSources} 个来源
					{#if result.multiSourceClaims} · {result.multiSourceClaims} 处结论获多源交叉印证{/if}
				</small>
			</div>
		</header>

		<ul class="intel-list">
			{#each result.picks as item (item.url)}
				<li class:is-cited={item.cited} class:is-suspect={item.tag === 'suspect'}>
					<span class="tag">{tagLabel(item.tag)}</span>
					<a href={item.url} target="_blank" rel="noopener noreferrer">
						{#if item.sourceNumber}[{item.sourceNumber}] {/if}{item.title}
					</a>
					<span class="hit">
						{#if item.cited}引用 {item.citationCount} 次{:else}未进正文{/if}
					</span>
				</li>
			{/each}
		</ul>

		{#if followup}
			<div class="intel-foot">
				<button type="button" class="intel-ask" data-halo-intel-followup on:click={askFollowup}>
					拿存疑或未引用资料去追问
				</button>
				<small>会把这几份来源填进对话输入框，由你确认发送</small>
			</div>
		{/if}
	</section>
{/if}

<style>
	.intel {
		display: flex;
		flex-direction: column;
		gap: 8px;
		margin-top: 10px;
		padding: 10px 12px;
		border-radius: 14px;
		background: linear-gradient(145deg, rgba(46, 29, 87, 0.08), rgba(23, 70, 107, 0.08));
		box-shadow: inset 0 0 0 1px var(--surface-border-strong, rgba(120, 130, 160, 0.25));
		font-size: 12px;
	}
	:global(.dark) .intel {
		background: linear-gradient(145deg, rgba(139, 111, 224, 0.14), rgba(85, 189, 255, 0.1));
	}
	.intel-head {
		display: flex;
		align-items: center;
		gap: 8px;
	}
	.intel-head img {
		width: 26px;
		height: 26px;
		flex: none;
		object-fit: contain;
	}
	.intel-head b {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 5px;
		font-size: 12.5px;
		font-weight: 750;
	}
	.intel-head em {
		padding: 0 6px;
		border-radius: 999px;
		background: #ffc83d;
		color: #2a1440;
		font-size: 11px;
		font-style: normal;
		font-weight: 800;
	}
	.intel-head small {
		display: block;
		color: var(--color-gray-500);
		font-size: 11.5px;
	}
	.intel-head .got {
		display: inline;
		font-weight: 500;
	}
	.intel-list {
		display: flex;
		flex-direction: column;
		gap: 5px;
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.intel-list li {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
		padding: 5px 8px;
		border-radius: 9px;
		background: rgba(120, 130, 160, 0.08);
	}
	.intel-list li.is-cited {
		background: rgba(34, 197, 94, 0.1);
	}
	.intel-list li.is-suspect {
		box-shadow: inset 0 0 0 1px rgba(245, 158, 11, 0.45);
	}
	.tag {
		flex: none;
		font-weight: 700;
	}
	.intel-list a {
		flex: 1;
		min-width: 120px;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		text-decoration: underline;
		text-underline-offset: 2px;
	}
	.hit {
		flex: none;
		font-size: 11px;
		font-weight: 700;
		color: var(--color-gray-500);
	}
	.intel-list li.is-cited .hit {
		color: #16a34a;
	}
	:global(.dark) .intel-list li.is-cited .hit {
		color: #86efac;
	}
	.intel-foot {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
	}
	.intel-ask {
		min-height: 34px;
		padding: 0 12px;
		border-radius: 999px;
		background: #ffc83d;
		box-shadow: inset 0 0 0 1.5px #2a1440;
		color: #2a1440;
		font-size: 12px;
		font-weight: 750;
	}
	.intel-foot small {
		color: var(--color-gray-500);
		font-size: 11.5px;
	}
</style>
