<script lang="ts">
	// 聊天生图等待期 · 暗房配方预热手牌 (ImageGenerationRun.svelte):
	// While a chat-inline image is rendering, deals 3 complementary modifier cards (光线/构图/画风/氛围)
	// missing from the prompt so the user can assemble and copy an upgraded prompt for next tweak —
	// never auto-regenerates or spends quota.
	import { onMount } from 'svelte';
	import { toast } from 'svelte-sonner';
	import { copyToClipboard } from '$lib/utils';
	import { artUrl } from './art';
	import {
		buildUpgradedPrompt,
		claimForgeReward,
		dealForgeCards,
		forgeRewarded,
		type ForgeCard
	} from './prompt-forge';
	import { change, closeSave, openSave, save } from './save';
	import { buzz, play, setMuted } from './sfx';

	export let messageId = '';
	export let prompt = '';
	export let live = false;
	export let owner = '';

	let ready = false;
	let seed = 0;
	let pickedIds: string[] = [];
	let paid = 0;

	onMount(() => {
		if (!owner) {
			ready = true;
			return;
		}
		void openSave(owner).finally(() => (ready = true));
		return () => closeSave(owner);
	});

	$: cards = dealForgeCards(prompt, seed);
	$: picked = cards.filter((c) => pickedIds.includes(c.id));
	$: upgraded = buildUpgradedPrompt(prompt, picked);
	$: key = messageId || `forge:${prompt.slice(0, 32)}`;
	$: rewarded = forgeRewarded($save, key);

	function toggle(card: ForgeCard) {
		if (pickedIds.includes(card.id)) {
			pickedIds = pickedIds.filter((id) => id !== card.id);
		} else if (pickedIds.length < 2) {
			pickedIds = [...pickedIds, card.id];
		} else {
			pickedIds = [pickedIds[1], card.id];
		}
		setMuted($save.pref.mute === true);
		play('tap');
	}

	function reroll() {
		seed += 1;
		pickedIds = [];
		setMuted($save.pref.mute === true);
		play('tap');
	}

	async function copyUpgraded() {
		if (!upgraded) return;
		const ok = await copyToClipboard(upgraded);
		if (ok) toast.success('已复制增强提示词，出图后不满意可直接粘贴微调');
		else toast.error('复制失败');
		if (owner && ready && !rewarded && picked.length > 0) {
			let earned = 0;
			change((s) => {
				earned = claimForgeReward(s, key);
			});
			paid = earned;
			setMuted($save.pref.mute === true);
			play(earned ? 'coin' : 'snap');
			buzz(18);
		}
	}
</script>

{#if ready && (live || picked.length > 0)}
	<section class="pf-box not-prose halo-own-size" aria-label="暗房配方预热" data-halo-prompt-forge={key}>
		<header class="pf-head">
			<img class="pf-icon" src={artUrl('icon-cauldron')} alt="" />
			<div class="pf-title">
				<b>暗房配方预热</b>
				<small>趁渲染挑 1–2 张手牌，配好下一张增强提示词（不自动重画）</small>
			</div>
			{#if rewarded}
				<span class="pf-done" role="status" data-halo-forge-done>
					✓ 已调色{#if paid}<em>+{paid} 星币</em>{/if}
				</span>
			{/if}
			<button type="button" class="pf-reroll" data-halo-forge-reroll on:click={reroll}>换三张</button>
		</header>

		<div class="pf-cards" role="group" aria-label="构图与光线修饰手牌">
			{#each cards as card (card.id)}
				{@const on = pickedIds.includes(card.id)}
				<button
					type="button"
					class="pf-card {on ? 'is-on' : ''}"
					aria-pressed={on}
					data-halo-forge-card={card.id}
					on:click={() => toggle(card)}
				>
					<span class="pf-dim">{card.dimLabel}</span>
					<b>{card.label}</b>
				</button>
			{/each}
		</div>

		{#if picked.length > 0}
			<div class="pf-preview" data-halo-forge-preview>
				<p>{upgraded}</p>
				<button type="button" class="pf-copy" data-halo-forge-copy on:click={copyUpgraded}>
					📋 复制增强提示词
				</button>
			</div>
		{/if}
	</section>
{/if}

<style>
	.pf-box {
		display: flex;
		flex-direction: column;
		gap: 7px;
		margin-top: 8px;
		padding: 9px 11px;
		border-radius: 13px;
		background: linear-gradient(135deg, rgba(255, 248, 230, 0.9), rgba(253, 242, 248, 0.8));
		box-shadow: inset 0 0 0 1px rgba(42, 20, 64, 0.14);
		font-size: 12px;
	}
	:global(.dark) .pf-box {
		background: linear-gradient(135deg, rgba(88, 28, 135, 0.2), rgba(157, 23, 77, 0.14));
		box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.11);
	}
	.pf-head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px 8px;
	}
	.pf-icon {
		width: 24px;
		height: 24px;
		flex: none;
		object-fit: contain;
	}
	.pf-title {
		display: flex;
		flex-direction: column;
		gap: 1px;
		flex: 1;
		min-width: 150px;
	}
	.pf-title b {
		font-size: 12.5px;
		font-weight: 800;
	}
	.pf-title small {
		font-size: 11px;
		color: var(--color-gray-600, #4b5563);
	}
	:global(.dark) .pf-title small {
		color: var(--color-gray-300, #d1d5db);
	}
	.pf-reroll {
		min-height: 26px;
		padding: 2px 9px;
		border-radius: 999px;
		background: rgba(120, 130, 160, 0.14);
		font-size: 11px;
		font-weight: 700;
	}
	.pf-done {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		font-weight: 700;
		color: #0f766e;
	}
	:global(.dark) .pf-done {
		color: #5eead4;
	}
	.pf-done em {
		padding: 0 6px;
		border-radius: 999px;
		background: #ffc83d;
		color: #2a1440;
		font-style: normal;
		font-size: 11px;
		font-weight: 800;
	}
	.pf-cards {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(120px, 1fr));
		gap: 6px;
	}
	.pf-card {
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: 2px;
		padding: 7px 9px;
		border-radius: 10px;
		background: rgba(255, 255, 255, 0.75);
		box-shadow: inset 0 0 0 1px rgba(42, 20, 64, 0.1);
		text-align: left;
		transition: background 0.14s ease;
	}
	:global(.dark) .pf-card {
		background: rgba(17, 24, 39, 0.48);
		box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.09);
	}
	.pf-card.is-on {
		background: #ffc83d;
		color: #2a1440;
		box-shadow: inset 0 0 0 1.5px #2a1440;
	}
	.pf-dim {
		font-size: 10.5px;
		opacity: 0.72;
		font-weight: 700;
	}
	.pf-card b {
		font-size: 12px;
		font-weight: 800;
	}
	.pf-preview {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
		padding: 6px 8px;
		border-radius: 9px;
		background: rgba(255, 255, 255, 0.62);
	}
	:global(.dark) .pf-preview {
		background: rgba(17, 24, 39, 0.4);
	}
	.pf-preview p {
		margin: 0;
		flex: 1;
		min-width: 160px;
		font-size: 11.5px;
		line-height: 1.4;
	}
	.pf-copy {
		min-height: 28px;
		padding: 2px 10px;
		border-radius: 999px;
		background: #2a1440;
		color: #fff8e6;
		font-size: 11.5px;
		font-weight: 750;
	}
	:global(.dark) .pf-copy {
		background: #ffc83d;
		color: #2a1440;
	}
</style>
