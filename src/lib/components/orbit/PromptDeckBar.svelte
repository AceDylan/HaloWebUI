<script lang="ts">
	// 指令卡组工坊 (/workspace/prompts — #389):
	// Audits the user's prompt deck (variable slots, preset dispatch) and offers a 1-tap
	// "手气抽一卡" bench to preview & copy a prompt (or starter template when sparse).
	import { onMount } from 'svelte';
	import './play-bar.css';
	import { toast } from 'svelte-sonner';
	import { copyToClipboard } from '$lib/utils/clipboard';
	import { artUrl } from './art';
	import { offPlays } from './off';
	import PlayOff from './PlayOff.svelte';
	import {
		analyzePromptDeck,
		claimDeckReward,
		deckRewarded,
		drawPromptCard,
		type DrawnPromptCard,
		type PromptCardLike
	} from './prompt-deck';
	import { dayKey } from './rand';
	import { change, closeSave, openSave, save } from './save';
	import { buzz, play, setMuted } from './sfx';

	export let prompts: PromptCardLike[] = [];
	export let owner = '';

	let ready = false;
	let drawn: DrawnPromptCard | null = null;
	let paid = 0;

	onMount(() => {
		if (!owner) {
			ready = true;
			return;
		}
		void openSave(owner).finally(() => (ready = true));
		return () => closeSave(owner);
	});

	$: audit = analyzePromptDeck(prompts);
	$: drawKey = drawn ? `${drawn.id}-${dayKey()}` : '';
	$: rewarded = drawKey ? deckRewarded($save, drawKey) : false;

	function drawOne() {
		drawn = drawPromptCard(prompts, drawn?.id || '');
		paid = 0;
		setMuted($save.pref.mute === true);
		play('tap');
	}

	function claim() {
		if (!owner || !drawn || !drawKey || deckRewarded($save, drawKey)) return;
		let earned = 0;
		change((s) => {
			earned = claimDeckReward(s, drawKey);
		});
		paid = earned;
		setMuted($save.pref.mute === true);
		play(earned ? 'coin' : 'gem');
		buzz(16);
	}

	async function copyDrawn() {
		if (!drawn?.content) return;
		if (await copyToClipboard(drawn.content)) {
			toast.success(drawn.isStarter ? '已复制精选模板，可直接去新建提示词' : '已复制提示词，可粘贴到聊天使用');
			claim();
		} else {
			toast.error('复制失败');
		}
	}
</script>

{#if ready && !$offPlays.has('prompt-deck')}
	<section class="plb not-prose halo-own-size" aria-label="指令卡组工坊" data-halo-prompt-deck>
		<header class="plb-head">
			<img class="plb-icon" src={artUrl('icon-pack')} alt="" />
			<div class="plb-text">
				<b>指令卡组工坊</b>
				<span class="plb-tag">{audit.rankLabel}</span>
				<small>
					{#if audit.total}共 {audit.total} 张{#if audit.withVarsCount}，{audit.withVarsCount} 张带变量{/if}{#if audit.withDispatchCount}，{audit.withDispatchCount} 张带预设{/if} · {/if}{audit.tip}
				</small>
			</div>
			<button type="button" class="plb-btn" data-halo-pd-draw on:click={drawOne}>
				{drawn ? '再抽一卡' : '手气抽一卡'}
			</button>
			<PlayOff id="prompt-deck" />
		</header>

		{#if drawn}
			<div class="plb-item" data-halo-pd-card={drawn.id}>
				<div class="plb-line">
					<b>{drawn.name}</b>
					{#if drawn.command}<code>{drawn.command}</code>{/if}
					{#if drawn.isStarter}<span class="plb-chip">精选模板</span>{/if}
					{#if drawn.vars.length}
						<span class="plb-chip">变量：{drawn.vars.join(' / ')}</span>
					{/if}
				</div>
				<p class="plb-note">{drawn.content}</p>
				<div class="plb-row">
					<button type="button" class="plb-btn" data-halo-pd-copy on:click={copyDrawn}>
						{drawn.isStarter ? '复制去新建' : '复制去试跑'}
					</button>
					{#if rewarded}
						<span class="plb-done" role="status" data-halo-pd-done>
							✓ 已试卡{#if paid}<em>+{paid} 星币</em>{/if}
						</span>
					{/if}
				</div>
			</div>
		{/if}
	</section>
{/if}

<style>
	.plb-item {
		flex-direction: column;
		align-items: stretch;
	}
	.plb-note {
		display: -webkit-box;
		overflow: hidden;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 4;
		line-clamp: 4;
		white-space: pre-wrap;
	}
</style>
