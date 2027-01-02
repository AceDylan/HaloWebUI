<script lang="ts">
	// What 蒙眼挑 says once the names are out: who wrote the answer one picked, whether the moderator
	// found the same one best, and how often this model was picked so far.
	import { onMount } from 'svelte';
	import type { DiscussAsk, DiscussPickNote } from '$lib/apis/discussions';
	import { answersOf, lettersOf } from '$lib/components/discuss/blind-table';
	import { artUrl } from './art';
	import { launch } from './launch';
	import { blindWinSummaryOf, keepPick } from './blind';
	import { BLIND_COINS, perkWorth, recent, takePerk } from './perk';
	import { change, closeSave, openSave, save } from './save';
	import { buzz, play, setMuted } from './sfx';

	export let ask: DiscussAsk;
	export let owner: string;
	export let note: DiscussPickNote;

	let ready = false;
	let paid = 0;
	const labelOf = (id: string) => ask.seats.find((seat) => seat.id === id)?.label ?? '';
	$: won = ask.seats.find((seat) => seat.id === note.pick);
	$: taste = won ? blindWinSummaryOf($save, 'd', won.model) : null;
	$: letters = [...lettersOf(ask)].map(([id, letter]) => `${letter} ${labelOf(id)}`).join(' · ');
	$: best = ask.conclusion?.status === 'done' ? ask.conclusion.best : undefined;
	$: judge = !best ? '' : best === 'tie' ? '主持人分不出高下' : best === note.pick ? '主持人也觉得它最好' : labelOf(best) ? `主持人更看好 ${labelOf(best)}` : '';

	onMount(() => {
		if (note.pick === 'peek') return;
		void openSave(owner).finally(() => {
			change((s) => {
				if (!recent(note.at / 1000)) return;
				const shown = answersOf(ask).map((turn) => ask.seats.find((seat) => seat.id === turn.seat)?.model ?? '');
				if (!keepPick(s, 'd', ask.id, shown.filter(Boolean), won?.model, new Map(ask.seats.map((seat) => [seat.model, seat.name || seat.label])))) return;
				paid = perkWorth(s, 'blind', ask.id, BLIND_COINS);
				takePerk(s, 'blind', ask.id, BLIND_COINS);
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
	<div class="vote" data-halo-blind-vote aria-live="polite">
		<img class="art" src={artUrl(won ? 'icon-cup' : 'icon-mirror')} alt="" />
		<div class="what">
			<div class="win-head">
				<b>{won ? `你挑的是 ${won.label} 写的` : '这次分不出'}{judge ? `，${judge}` : ''}</b>
				{#if taste?.shown}
					<span class="rate-chip" data-halo-vote-rate>胜率 {taste.rate}%</span>
				{/if}
				{#if taste?.isFav}
					<span class="fav-chip" data-halo-vote-fav>本命常胜</span>
				{/if}
			</div>
			<small>{letters}{taste?.won ? ` · 你挑中它 ${taste.won} 次，它一共出场 ${taste.shown} 次` : ''}</small>
		</div>
		{#if paid}<span class="coins"><img src={artUrl('icon-coin')} alt="星币" />+{paid}</span>{/if}
		<button
			type="button"
			class="taste-btn"
			data-halo-vote-open-taste
			title="进星港我的眼光看回答常胜榜并一键设默认模型"
			on:click={() => void launch('taste')}
		>
			我的眼光 ›
		</button>
	</div>
{/if}

<style>
	.vote {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px 10px;
		padding: 8px 14px 8px 10px;
		border-radius: 16px;
		background: var(--surface-base);
		box-shadow: inset 0 0 0 1px var(--surface-border-strong);
	}
	:global(.dark) .vote {
		background: var(--surface-raised);
	}
	.art {
		flex: none;
		width: 40px;
		height: 40px;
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
		font-size: 13.5px;
		font-weight: 650;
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
		font-size: 13.5px;
		font-weight: 700;
	}
	.coins img {
		width: 22px;
		height: 22px;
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
</style>
