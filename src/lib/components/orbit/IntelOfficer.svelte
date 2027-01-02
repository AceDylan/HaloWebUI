<script lang="ts">
	// 精答情报官揭晓卡: shown below a finished AnswerDesk reply when 游戏点缀 is on and web sources
	// exist. Reveals how many of the user's tagged sources were actually cited, highlights multi-
	// source corroborated claims, and offers a one-tap follow-up prompt into the chat input.
	import { onMount } from 'svelte';
	import './play-bar.css';
	import { putInChat } from '$lib/components/answer/to-chat';
	import { artUrl } from './art';
	import { launch } from './launch';
	import { offPlays } from './off';
	import PlayOff from './PlayOff.svelte';
	import {
		buildIntelFollowup,
		claimIntelReward,
		evaluateIntel,
		INTEL_TAGS,
		intelFresh,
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
		if (!marked($save, 'intel', runKey) && intelFresh(runKey)) {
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
		return INTEL_TAGS.find((t) => t.key === key)?.label ?? key;
	}

	function askFollowup() {
		if (!followup) return;
		putInChat(chatId, owner, followup);
	}
</script>

{#if picks.length > 0 && !$offPlays.has('intel')}
	<section class="plb not-prose halo-own-size" aria-label="精答情报官揭晓" data-halo-intel-reveal={runKey}>
		<header class="plb-head">
			<img class="plb-icon" src={artUrl('icon-orb')} alt="" />
			<div class="plb-text">
				<b>
					情报官复盘 · 你标的 {result.picks.length} 份资料有 {result.citedPickCount} 份被回答引用
					{#if paid}<em class="plb-coin">+{paid} 星币</em>{:else if alreadyMarked}<span class="plb-tag">已入档案</span>{/if}
				</b>
				<small>
					全篇共引用 {result.totalCitedSources} 个来源
					{#if result.multiSourceClaims} · {result.multiSourceClaims} 处结论获多源交叉印证{/if}
				</small>
			</div>
			<button
				type="button"
				class="plb-btn"
				data-halo-intel-open-taste
				title="进星港我的眼光看情报官累计引用命中率"
				on:click={() => void launch('taste')}
			>
				我的眼光 ›
			</button>
			<PlayOff id="intel" />
		</header>

		<ul class="plb-list">
			{#each result.picks as item (item.url)}
				<li class="plb-item" class:is-cited={item.cited} class:is-suspect={item.tag === 'suspect'}>
					<span class="plb-chip {item.tag === 'suspect' ? 'is-warn' : ''}">{tagLabel(item.tag)}</span>
					<a class="plb-grow" href={item.url} target="_blank" rel="noopener noreferrer">
						{#if item.sourceNumber}[{item.sourceNumber}] {/if}{item.title}
					</a>
					<span class="plb-chip {item.cited ? 'is-good' : ''}">
						{#if item.cited}引用 {item.citationCount} 次{:else}未进正文{/if}
					</span>
				</li>
			{/each}
		</ul>

		{#if followup}
			<div class="plb-row">
				<button type="button" class="plb-btn" data-halo-intel-followup on:click={askFollowup}>
					拿存疑或未引用资料去追问
				</button>
				<small>会把这几份来源填进对话输入框，由你确认发送</small>
			</div>
		{/if}
	</section>
{/if}
