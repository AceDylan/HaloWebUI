<script lang="ts">
	// 指令卡组工坊 (/workspace/prompts — #389):
	// Audits the user's prompt deck (variable slots, preset dispatch) and offers a 1-tap
	// "手气抽一卡" bench to preview & copy a prompt (or starter template when sparse).
	import { onMount } from 'svelte';
	import { toast } from 'svelte-sonner';
	import { copyToClipboard } from '$lib/utils/clipboard';
	import { artUrl } from './art';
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
	let drawSeed = 0.19;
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
		drawSeed = (drawSeed + 0.41) % 1;
		drawn = drawPromptCard(prompts, drawn?.id || '', drawSeed);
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

{#if ready}
	<section class="pd-box not-prose halo-own-size" aria-label="指令卡组工坊" data-halo-prompt-deck>
		<header class="pd-head">
			<img class="pd-icon" src={artUrl('icon-pack')} alt="" />
			<div class="pd-title">
				<b>指令卡组工坊</b>
				<span class="pd-badge">{audit.rankLabel}</span>
				<small>
					共 {audit.total} 张（启用 {audit.activeCount} · 变量槽 {audit.withVarsCount} · 配装 {audit.withDispatchCount}）· {audit.tip}
				</small>
			</div>
			<button type="button" class="pd-draw" data-halo-pd-draw on:click={drawOne}>
				🎲 {drawn ? '再抽一卡' : '手气抽一卡'}
			</button>
		</header>

		{#if drawn}
			<div class="pd-card" data-halo-pd-card={drawn.id}>
				<div class="pd-card-top">
					<b>{drawn.name}</b>
					{#if drawn.command}<code>{drawn.command}</code>{/if}
					{#if drawn.isStarter}<span class="pd-starter">精选模板</span>{/if}
					{#if drawn.vars.length}
						<span class="pd-vars">变量：{drawn.vars.join(' / ')}</span>
					{/if}
				</div>
				<p class="pd-preview">{drawn.content}</p>
				<div class="pd-ops">
					<button type="button" class="pd-copy" data-halo-pd-copy on:click={copyDrawn}>
						📋 {drawn.isStarter ? '复制去新建' : '复制去试跑'}
					</button>
					{#if rewarded}
						<span class="pd-done" role="status" data-halo-pd-done>
							✓ 已试卡{#if paid}<em>+{paid} 星币</em>{/if}
						</span>
					{/if}
				</div>
			</div>
		{/if}
	</section>
{/if}

<style>
	.pd-box {
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 11px 13px;
		border-radius: 14px;
		background: linear-gradient(135deg, rgba(255, 248, 230, 0.92), rgba(243, 232, 255, 0.72));
		box-shadow: inset 0 0 0 1px rgba(42, 20, 64, 0.14);
		font-size: 12px;
	}
	:global(.dark) .pd-box {
		background: linear-gradient(135deg, rgba(59, 7, 100, 0.3), rgba(30, 41, 59, 0.56));
		box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.12);
	}
	.pd-head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
	}
	.pd-icon {
		width: 28px;
		height: 28px;
		flex: none;
		object-fit: contain;
	}
	.pd-title {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 3px 7px;
		min-width: 0;
		flex: 1 1 190px;
	}
	.pd-title b {
		font-size: 13px;
		font-weight: 900;
		color: #2a1440;
	}
	:global(.dark) .pd-title b {
		color: #f5f3ff;
	}
	.pd-title small {
		flex: 1 0 100%;
		font-size: 11px;
		color: #4b5563;
	}
	:global(.dark) .pd-title small {
		color: #cbd5e1;
	}
	.pd-badge,
	.pd-starter {
		padding: 1px 7px;
		border-radius: 999px;
		background: rgba(255, 200, 61, 0.38);
		color: #2a1440;
		font-size: 10.5px;
		font-weight: 800;
	}
	:global(.dark) .pd-badge,
	:global(.dark) .pd-starter {
		color: #fde68a;
	}
	.pd-draw,
	.pd-copy {
		min-height: 36px;
		padding: 0 11px;
		border-radius: 9px;
		font-size: 11.5px;
		font-weight: 800;
		cursor: pointer;
	}
	.pd-draw {
		background: #2a1440;
		border: none;
		color: #fff8e6;
	}
	:global(.dark) .pd-draw {
		background: #ffc83d;
		color: #2a1440;
	}
	.pd-card {
		display: flex;
		flex-direction: column;
		gap: 7px;
		padding: 9px 11px;
		border-radius: 10px;
		background: rgba(255, 255, 255, 0.82);
	}
	:global(.dark) .pd-card {
		background: rgba(15, 23, 42, 0.56);
	}
	.pd-card-top {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
	}
	.pd-card-top code {
		font-size: 11px;
		padding: 1px 5px;
		border-radius: 6px;
		background: rgba(42, 20, 64, 0.08);
	}
	.pd-vars {
		font-size: 11px;
		color: #6d28d9;
		font-weight: 700;
	}
	:global(.dark) .pd-vars {
		color: #c4b5fd;
	}
	.pd-preview {
		margin: 0;
		font-size: 11.5px;
		line-height: 1.5;
		color: #374151;
		display: -webkit-box;
		-webkit-line-clamp: 3;
		-webkit-box-orient: vertical;
		overflow: hidden;
		white-space: pre-wrap;
	}
	:global(.dark) .pd-preview {
		color: #d1d5db;
	}
	.pd-ops {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
	}
	.pd-copy {
		background: #ffc83d;
		border: 1.5px solid #2a1440;
		color: #2a1440;
	}
	.pd-done {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		font-weight: 800;
		color: #0f766e;
	}
	:global(.dark) .pd-done {
		color: #5eead4;
	}
	.pd-done em {
		font-style: normal;
		color: #b45309;
	}
</style>
