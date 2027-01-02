<script lang="ts">
	// What 蒙眼选 says once the names are out: how often this model was picked, and the offer to draw
	// with it from now on when that is clear enough.
	import { onMount } from 'svelte';
	import { toast } from 'svelte-sonner';
	import { getImageDefaultModelBrief, setImageDefaultModel } from '$lib/apis/image-default-model';
	import { artUrl } from './art';
	import { launch } from './launch';
	import { blindWinSummaryOf, favourite, keepPick, type BlindEnd } from './blind';
	import { BLIND_COINS, perkWorth, takePerk } from './perk';
	import { change, closeSave, openSave, save } from './save';
	import { buzz, play, setMuted } from './sfx';

	export let owner: string;
	export let row: string;
	export let end: BlindEnd;
	/** the pictures that were there to pick from */
	export let shown: { slot: number; value: string; label: string }[];
	/** an old row opened again that was picked before: told again, never counted again */
	export let settled = false;
	/** an admin's default is also what Hermes draws with */
	export let admin = false;

	let ready = false;
	let paid = 0;
	let isDefault = true;
	let asking = false;

	$: won = shown.find((cell) => cell.slot === end);
	$: taste = won ? blindWinSummaryOf($save, 'i', won.value) : null;
	$: offer = ready && won && !isDefault && favourite($save, 'i', won.value);

	onMount(() => {
		void openSave(owner).finally(() => {
			if (!settled) change((s) => {
				if (!keepPick(s, 'i', row, shown.map((cell) => cell.value), won?.value, new Map(shown.map((cell) => [cell.value, cell.label])))) return;
				paid = perkWorth(s, 'blind', row, BLIND_COINS);
				takePerk(s, 'blind', row, BLIND_COINS);
			});
			ready = true;
			if (paid) {
				setMuted($save.pref.mute === true);
				play('coin');
				buzz(30);
			}
			if (won && favourite($save, 'i', won.value))
				void getImageDefaultModelBrief(localStorage.token)
					.then(({ model }) => (isDefault = model === won?.value))
					.catch(() => {});
		});
		return () => closeSave(owner);
	});

	async function adopt() {
		if (!won || asking) return;
		asking = true;
		try {
			await setImageDefaultModel(localStorage.token, won.value);
			isDefault = true;
			toast.success(`默认出图模型换成了 ${won.label}`);
		} catch (error) {
			toast.error(error instanceof Error ? error.message : '没换成，请稍后再试');
		} finally {
			asking = false;
		}
	}
</script>

{#if ready}
	<div class="pick" data-halo-blind-result aria-live="polite">
		<img class="art" src={artUrl(won ? 'icon-cup' : 'icon-mirror')} alt="" />
		<div class="what">
			{#if won}
				<div class="win-head">
					<b>这张是 {won.label} 画的</b>
					{#if taste?.shown}
						<span class="rate-chip" data-halo-blind-rate>胜率 {taste.rate}%</span>
					{/if}
					{#if taste?.isFav}
						<span class="fav-chip" data-halo-blind-fav>本命常胜</span>
					{/if}
				</div>
				<small>你挑中它 {taste?.won} 次，它一共出场 {taste?.shown} 次</small>
			{:else}
				<b>{end === 'gone' ? '当时挑的那张已经删了' : end === 'tie' ? '这次分不出' : '这次都不满意'}</b>
				<small>{end === 'gone' ? '剩下的还能对着看' : '各记一次出场，谁也不算赢'}</small>
			{/if}
		</div>
		{#if paid}<span class="coins"><img src={artUrl('icon-coin')} alt="星币" />+{paid}</span>{/if}
		<button
			type="button"
			class="taste-btn"
			data-halo-blind-open-taste
			title="进星港我的眼光看画画常胜榜并可随时换默认模型"
			on:click={() => void launch('taste')}
		>
			我的眼光 ›
		</button>
		{#if offer}
			<div class="offer">
				<p>你多半挑它，设为默认出图模型？默认对所有题材都生效{admin ? '，Hermes 里的配图和封面也会跟着换' : ''}。</p>
				<button type="button" disabled={asking} on:click={adopt}>{asking ? '正在换…' : '设为默认'}</button>
			</div>
		{/if}
	</div>
{/if}

<style>
	.pick {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px 10px;
		margin-top: 12px;
		padding: 8px 12px 8px 8px;
		border-radius: 16px;
		background: var(--surface-base);
		box-shadow: inset 0 0 0 1px var(--surface-border-strong);
	}
	:global(.dark) .pick {
		background: var(--surface-raised);
	}
	.art {
		flex: none;
		width: 40px;
		height: 40px;
		object-fit: contain;
	}
	.what {
		flex: 1 1 10rem;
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
	b {
		display: block;
		overflow-wrap: anywhere;
		font-size: 13px;
		font-weight: 650;
		line-height: 1.35;
	}
	small,
	p {
		color: var(--color-gray-500);
		font-size: 12px;
		font-variant-numeric: tabular-nums;
		line-height: 1.45;
	}
	.coins {
		display: inline-flex;
		flex: none;
		align-items: center;
		gap: 2px;
		font-size: 13.5px;
		font-weight: 700;
		font-variant-numeric: tabular-nums;
	}
	.taste-btn {
		flex: none;
		min-height: 32px;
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
	.coins img {
		width: 22px;
		height: 22px;
	}
	.offer {
		display: flex;
		flex: 1 0 100%;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px 12px;
		padding: 8px 0 2px 4px;
		border-top: 1px solid var(--surface-border);
	}
	.offer p {
		flex: 1 1 14rem;
		margin: 0;
	}
	.offer button {
		min-height: 40px;
		padding: 0 14px;
		border-radius: 12px;
		background: #ffc83d;
		box-shadow: inset 0 0 0 2px #2a1440;
		color: #2a1440;
		font-size: 13px;
		font-weight: 700;
	}
	.offer button:disabled {
		opacity: 0.6;
	}
</style>
