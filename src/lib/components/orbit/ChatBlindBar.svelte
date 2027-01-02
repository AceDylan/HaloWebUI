<script lang="ts">
	// What 聊天蒙眼比 says once the names are out: who wrote the picked reply, how often that model
	// wins in blind tests (merged into 我的眼光's 「回答，你常挑」), and an optional one-tap switch.
	import { onMount } from 'svelte';
	import { artUrl } from './art';
	import { launch } from './launch';
	import { blindWinSummaryOf, keepPick, type BlindChoiceItem } from './blind';
	import { BLIND_COINS, perkWorth, takePerk } from './perk';
	import { add, change, closeSave, openSave, save } from './save';
	import { buzz, play, setMuted } from './sfx';

	export let owner: string;
	export let rowId: string;
	export let items: BlindChoiceItem[];
	/** Picked message id, 'tie' (no winner), or 'peek' (revealed without voting). */
	export let pickedId: string | 'tie' | 'peek';
	/** Whether the picked branch is already shown as the active branch in the chat. */
	export let switched = false;
	export let onSwitch: ((id: string) => void) | null = null;

	let ready = false;
	let paid = 0;

	$: won = pickedId !== 'tie' && pickedId !== 'peek' ? items.find((item) => item.id === pickedId) : undefined;
	$: taste = won ? blindWinSummaryOf($save, 'd', won.model) : null;
	$: lineup = items.map((item, i) => `${'甲乙丙丁戊己'[i] ?? i + 1} ${item.label}`).join(' · ');

	onMount(() => {
		if (!owner || pickedId === 'peek') {
			ready = true;
			return;
		}
		void openSave(owner).finally(() => {
			change((s) => {
				const shown = items.map((item) => item.model).filter(Boolean);
				const names = new Map(items.filter((item) => item.model && item.label).map((item) => [item.model, item.label]));
				if (!keepPick(s, 'd', rowId, shown, won?.model, names)) return;
				add(s, 'blind.c');
				paid = perkWorth(s, 'blind', rowId, BLIND_COINS);
				takePerk(s, 'blind', rowId, BLIND_COINS);
			});
			ready = true;
			if (paid) {
				setMuted($save.pref.mute === true);
				play('coin');
				buzz(30);
			}
		});
		return () => closeSave(owner);
	});
</script>

{#if ready}
	<div class="chat-blind-bar" data-halo-chat-blind-result aria-live="polite">
		<img class="art" src={artUrl(won ? 'icon-cup' : 'icon-mirror')} alt="" />
		<div class="what">
			{#if won}
				<div class="win-head">
					<b>你挑的是 {won.label} 写的</b>
					{#if taste?.shown}
						<span class="rate-chip" data-halo-chat-blind-rate>胜率 {taste.rate}%</span>
					{/if}
					{#if taste?.isFav}
						<span class="fav-chip" data-halo-chat-blind-fav>本命常胜</span>
					{/if}
				</div>
				<small>
					{lineup}
					{#if taste?.shown}
						· 你挑中它 {taste.won} 次，它一共出场 {taste.shown} 次
					{/if}
				</small>
			{:else if pickedId === 'tie'}
				<b>这次分不出高下</b>
				<small>{lineup} · 各记一次出场，谁也不算赢</small>
			{:else}
				<b>已揭晓模型名</b>
				<small>{lineup}</small>
			{/if}
		</div>
		{#if paid}
			<span class="coins" data-halo-chat-blind-coins><img src={artUrl('icon-coin')} alt="星币" />+{paid}</span>
		{/if}
		{#if won && onSwitch}
			{#if switched}
				<span class="done-chip" data-halo-chat-blind-switched>已切为主分支</span>
			{:else}
				<button type="button" class="switch-btn" data-halo-chat-blind-switch on:click={() => onSwitch?.(won.id)}>
					用这版继续聊
				</button>
			{/if}
		{/if}
		<button
			type="button"
			class="taste-btn"
			data-halo-chat-blind-open-taste
			title="进星港我的眼光看完整盲测榜，并可一键设默认模型"
			on:click={() => void launch('taste')}
		>
			我的眼光 ›
		</button>
	</div>
{/if}

<style>
	.chat-blind-bar {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px 10px;
		padding: 8px 12px 8px 8px;
		border-radius: 14px;
		background: var(--surface-base);
		box-shadow: inset 0 0 0 1px var(--surface-border-strong);
	}
	:global(.dark) .chat-blind-bar {
		background: var(--surface-raised);
	}
	.art {
		flex: none;
		width: 36px;
		height: 36px;
		object-fit: contain;
	}
	.what {
		flex: 1 1 11rem;
		min-width: 0;
	}
	.win-head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 5px;
	}
	.rate-chip,
	.fav-chip {
		padding: 1px 7px;
		border-radius: 999px;
		font-size: 11px;
		font-weight: 750;
	}
	.rate-chip {
		background: rgba(120, 130, 160, 0.16);
	}
	.fav-chip {
		background: #ffc83d;
		color: #2a1440;
	}
	b,
	small {
		display: block;
		overflow-wrap: anywhere;
		line-height: 1.45;
	}
	b {
		font-size: 13px;
		font-weight: 700;
	}
	small {
		color: var(--color-gray-500);
		font-size: 12px;
		font-variant-numeric: tabular-nums;
	}
	.coins {
		display: inline-flex;
		flex: none;
		align-items: center;
		gap: 2px;
		font-size: 13px;
		font-weight: 700;
		font-variant-numeric: tabular-nums;
	}
	.coins img {
		width: 20px;
		height: 20px;
	}
	.switch-btn {
		flex: none;
		min-height: 36px;
		padding: 0 12px;
		border-radius: 10px;
		background: #ffc83d;
		box-shadow: inset 0 0 0 1.5px #2a1440;
		color: #2a1440;
		font-size: 12.5px;
		font-weight: 700;
	}
	.taste-btn {
		flex: none;
		min-height: 34px;
		padding: 0 10px;
		border-radius: 10px;
		background: rgba(120, 110, 150, 0.14);
		color: inherit;
		font-size: 12px;
		font-weight: 700;
		cursor: pointer;
	}
	.taste-btn:hover {
		background: rgba(120, 110, 150, 0.24);
	}
	.done-chip {
		flex: none;
		padding: 3px 9px;
		border-radius: 999px;
		background: #d5f7e4;
		color: #164935;
		font-size: 11.5px;
		font-weight: 700;
	}
</style>
