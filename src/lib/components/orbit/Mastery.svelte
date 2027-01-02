<script lang="ts">
	// 舰长手册: how far one has come in every game, the captain's rank, and the week's wanted list.
	import { onDestroy, onMount } from 'svelte';
	import { hermesBackgroundRuns, workActivity } from '$lib/stores';
	import { artUrl } from './art';
	import { byDuty, crewBook, onDuty, roster } from './crew-live';
	import {
		BOUNTY_ALL, BOUNTY_PRIZE, bountiesOf, bountiesReady, bountyFar, bountyTaken, captainLevel, captainNext, captainOf, captainRanks, captainWaiting, handbookWaiting, levelsWaiting, MASTER_MOST, masterBonus, prizeAt, prizeWaiting, rankAt, standingOf, takeBounties, takeCaptain, takeHandbook, takeLevels, tracks, weeksOpen,
		type Track
	} from './mastery';
	import { recommendedTracksOf } from './mastery-guide';
	import { dayAfter, startOf } from './deeds';
	import { change, save } from './save';
	import { buzz, play } from './sfx';
	import { loadToday, todayCounts } from './today';
	import type { Place } from './ui';
	import { gainsOf, type Gains } from './waits';
	import { workPulsesOf } from './work-pulse';

	export let go: (place: Place) => void;

	let now = Date.now();
	const clock = setInterval(() => (now = Date.now()), 30_000);
	onMount(() => {
		void loadToday(30_000);
	});
	onDestroy(() => clearInterval(clock));

	let got: Gains | null = null;
	$: level = captainLevel($save);
	$: rank = captainOf(level);
	$: next = captainNext(level);
	$: ready = handbookWaiting($save, now);
	$: week = weeksOpen(now)[0];
	$: old = weeksOpen(now)[1];
	$: oldReady = bountiesReady($save, old).length;
	$: wanted = bountiesOf(week).map((b, i) => ({ ...b, i, far: bountyFar($save, week, b), taken: bountyTaken($save, week, i) }));
	$: left = Math.max(0, startOf(dayAfter(week, 7)) - now / 1000);
	$: rows = tracks.map((t) => ({ t, at: standingOf($save, t), wait: levelsWaiting($save, t), bonus: masterBonus($save, t.id) })).sort((a, b) => b.at.xp - a.at.xp);
	$: pulses = workPulsesOf({
		save: $save,
		todayCounts: $todayCounts,
		runningTasks: $hermesBackgroundRuns.length,
		runningWork: $workActivity.filter((w) => w.kind !== 'chat').length,
		crewBook: $crewBook,
		onDutyCount: byDuty($roster).filter(onDuty).length
	});
	$: picks = recommendedTracksOf($save, pulses, 2);

	function collect(take: (s: Parameters<Parameters<typeof change>[0]>[0]) => void) {
		const before = $save;
		change(take);
		got = gainsOf(before, $save);
		play('chest');
		buzz(40);
	}
	const number = (n: number) => Math.round(n).toLocaleString('en-US');
	const nextPrize = (t: Track, at: number) => {
		const p = prizeAt(Math.min(MASTER_MOST, at + 1));
		return `${p.coins} 星币${p.candy ? '、星糖' : ''}${p.shards ? `、碎片 ${p.shards}` : ''}`;
	};
</script>

<div class="g-roll">
	<div class="wrap">
		<section class="g-card captain">
			<img src={artUrl('icon-hat')} alt="" />
			<div>
				<b>{rank.name} <span class="g-tag">总等级 {level} / {tracks.length * MASTER_MOST}</span></b>
				<span class="g-bar"><i style:width={`${next ? Math.max(3, ((level - (rank.at > level ? 0 : rank.at)) / (next.at - (rank.at > level ? 0 : rank.at))) * 100) : 100}%`} style:background="var(--gold)"></i></span>
				<small>{next ? `再升 ${next.at - level} 级是「${next.name}」，奖 ${number(next.prize.coins)} 星币、星糖 ${next.prize.candy}、碎片 ${next.prize.shards}` : '最高的头衔，全星港只有你。'}</small>
			</div>
			<button type="button" class="g-btn is-gold" disabled={!ready} on:click={() => collect((s) => takeHandbook(s, now))}>{ready ? `全收下（${ready}）` : '都领了'}</button>
		</section>

		{#if picks.length}
			<section class="g-card picks-card" aria-label="今日冲级推荐" data-halo-mastery-picks>
				<div class="head">
					<h3>今日最划算冲级</h3>
					<small>结合今日真活联动与升级进度挑选</small>
				</div>
				<div class="picks-grid">
					{#each picks as p (p.track.id)}
						<div class="pick-row" data-halo-mastery-pick={p.track.id}>
							<img src={artUrl(p.track.art)} alt="" />
							<div>
								<b>{p.track.name} · Lv.{p.standing.level}</b>
								<small>{p.reason}</small>
							</div>
							<button type="button" class="g-btn is-small is-sky" on:click={() => go(p.track.place)}>直达</button>
						</div>
					{/each}
				</div>
			</section>
		{/if}

		<section class="g-card">
			<div class="head"><h3>本周悬赏</h3><span class="g-tag">还剩 {left > 86400 ? `${Math.floor(left / 86400)} 天` : `${Math.ceil(left / 3600)} 小时`}</span></div>
			<div class="bounties">
				{#each wanted as b (b.key)}
					<div class="bounty" class:is-taken={b.taken}>
						<img src={artUrl(b.art)} alt="" />
						<div><b>{b.text}</b><span class="g-bar"><i style:width={`${Math.min(100, (b.far / b.need) * 100)}%`}></i></span><small>{number(Math.min(b.far, b.need))} / {number(b.need)}</small></div>
						{#if b.taken}<span class="done">领了</span>
						{:else if b.far >= b.need}<button type="button" class="g-btn is-small is-gold" on:click={() => collect((s) => takeBounties(s, week, [b.i]))}>领奖</button>
						{:else}<button type="button" class="g-btn is-small" on:click={() => go(b.place)}>去</button>{/if}
					</div>
				{/each}
			</div>
			<small>每张 {BOUNTY_PRIZE.coins} 星币和 {BOUNTY_PRIZE.shards} 块碎片；五张都完成，再得 {BOUNTY_ALL.coins} 星币、{BOUNTY_ALL.candy} 颗星糖、{BOUNTY_ALL.shards} 块碎片。每周一换新。</small>
			{#if oldReady}<div class="g-acts"><button type="button" class="g-btn is-small is-mint" on:click={() => collect((s) => takeBounties(s, old))}>上周还有 {oldReady} 张没领</button></div>{/if}
		</section>

		<div class="tracks">
			{#each rows as { t, at, wait, bonus } (t.id)}
				<section class="g-card track" style:--tone={t.color}>
					<button type="button" class="pic" aria-label={`去${t.name}`} on:click={() => go(t.place)}><img src={artUrl(t.art)} alt="" loading="lazy" /></button>
					<div>
						<b>{t.name} <span class="g-tag">Lv.{at.level} {rankAt(at.level)}</span></b>
						<span class="g-bar"><i style:width={`${at.need ? (at.into / at.need) * 100 : 100}%`} style:background="var(--tone)"></i></span>
						<small>{at.need ? `${number(at.into)} / ${number(at.need)}，升级奖 ${nextPrize(t, at.level)}` : '一百级了'}</small>
						<small>{t.how}{bonus ? ` · 现在这里的星币 +${Math.round(bonus * 100)}%` : ' · 每两级，这里的星币 +1%'}</small>
					</div>
					{#if wait}<button type="button" class="g-btn is-small is-gold" aria-label={`领${t.name}的升级奖`} on:click={() => collect((s) => void takeLevels(s, t))}><img src={artUrl('icon-coin')} alt="" />{number(prizeWaiting($save, t).coins)}</button>{/if}
				</section>
			{/each}
		</div>

		<section class="g-card">
			<div class="head"><h3>头衔</h3>{#if captainWaiting($save, level).length}<button type="button" class="g-btn is-small is-gold" on:click={() => collect(takeCaptain)}>领头衔奖</button>{/if}</div>
			<ol class="ranks">{#each captainRanks as r (r.at)}<li class:is-won={level >= r.at} class:is-now={r === rank && level >= r.at}><b>{r.name}</b><small>{r.at} 级</small></li>{/each}</ol>
		</section>
	</div>
</div>

{#if got}
	<div class="g-veil"><div class="g-sheet" role="dialog" aria-label="收下的奖励">
		<img class="prize" src={artUrl('icon-chest-open')} alt="" />
		<h3>收好了</h3>
		<div class="loot">
			{#if got.coins}<span><img src={artUrl('icon-coin')} alt="星币" />+{number(got.coins)}</span>{/if}
			{#if got.shards}<span><img src={artUrl('icon-star')} alt="碎片" />+{got.shards}</span>{/if}
			{#if got.candy}<span><img src={artUrl('icon-candy')} alt="星糖" />+{got.candy}</span>{/if}
		</div>
		<div class="g-acts"><button type="button" class="g-btn is-gold" on:click={() => (got = null)}>好</button></div>
	</div></div>
{/if}

<style>
	.wrap {
		display: grid;
		gap: 13px;
		padding: 13px 12px 22px;
	}
	.captain,
	.bounty,
	.track {
		display: flex;
		align-items: center;
		gap: 11px;
	}
	.captain {
		flex-wrap: wrap;
		background: linear-gradient(120deg, #fff3c4, #ffe0c9);
	}
	.captain > img {
		width: 62px;
	}
	.captain > div {
		flex: 1 1 200px;
	}
	.captain > button {
		flex: 0 1 auto;
		margin-left: auto;
	}
	.captain b {
		font-size: 18px;
	}
	.picks-card {
		background: linear-gradient(120deg, #e7f6ff, #f3eaff);
	}
	.picks-grid {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(260px, 100%), 1fr));
		gap: 8px;
	}
	.pick-row {
		display: flex;
		align-items: center;
		gap: 9px;
		padding: 7px 10px;
		border: 2.5px solid var(--ink);
		border-radius: 14px;
		background: var(--paper);
	}
	.pick-row img {
		width: 36px;
		height: 36px;
		flex: none;
		object-fit: contain;
	}
	.pick-row > div {
		flex: 1;
		min-width: 0;
	}
	b {
		font-weight: 900;
	}
	.bounty > div,
	.track > div {
		flex: 1;
		min-width: 0;
	}
	small {
		display: block;
	}
	.head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		margin-bottom: 8px;
	}
	h3 {
		margin: 0;
		font-size: 17px;
		font-weight: 900;
	}
	.bounties,
	.tracks {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(300px, 100%), 1fr));
		gap: 10px;
	}
	.bounties {
		margin-bottom: 8px;
	}
	.bounty {
		padding: 7px 10px;
		border: 2px solid var(--ink);
		border-radius: 15px;
		background: #fff6e4;
	}
	.bounty.is-taken {
		opacity: 0.6;
	}
	.bounty > img {
		width: 44px;
		height: 44px;
		object-fit: contain;
	}
	.done {
		color: var(--soft);
		font-size: 13px;
		font-weight: 800;
	}
	.pic {
		display: grid;
		flex: none;
		place-items: center;
		width: 66px;
		height: 66px;
		padding: 4px;
		border: 3px solid var(--ink);
		border-radius: 18px;
		background: color-mix(in srgb, var(--tone) 45%, #fffdf8);
		cursor: pointer;
	}
	.pic img {
		max-width: 100%;
		max-height: 100%;
		object-fit: contain;
	}
	.ranks {
		display: flex;
		flex-wrap: wrap;
		gap: 7px;
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.ranks li {
		padding: 3px 11px;
		border: 2px solid #b9adc6;
		border-radius: 12px;
		background: #f2e9dc;
		color: #9486a6;
		font-size: 13px;
		text-align: center;
	}
	.ranks .is-won {
		border-color: var(--ink);
		background: #fff6cf;
		color: var(--ink);
	}
	.ranks .is-now {
		background: var(--gold);
	}
	.prize {
		width: 110px;
		margin: -46px auto 2px;
	}
	.loot {
		display: flex;
		flex-wrap: wrap;
		justify-content: center;
		gap: 9px;
		margin: 10px 0;
	}
	.loot span {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		padding: 5px 12px;
		border: 3px solid var(--ink);
		border-radius: 14px;
		background: var(--paper);
		font-weight: 900;
	}
	.loot img {
		width: 26px;
	}
</style>
