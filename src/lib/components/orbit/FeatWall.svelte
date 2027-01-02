<script lang="ts">
	import { artUrl } from './art';
	import { almostFeatsOf, artOf, coinsFor, takeFeats, tierOf, TIERS, waitingCoins, type FeatRow } from './feats';
	import MedalView from './MedalView.svelte';
	import { featActionFor } from './port-ops';
	import { change } from './save';
	import { buzz, play } from './sfx';
	import { portGo, type Place } from './ui';

	export let rows: FeatRow[];
	export let go: ((place: Place) => void) | null = null;

	let open = '';
	$: row = rows.find((r) => r.feat.id === open);
	$: known = rows.filter((r) => !r.feat.secret);
	$: secret = rows.filter((r) => r.feat.secret);
	$: won = rows.reduce((sum, r) => sum + r.won, 0);
	$: all = rows.reduce((sum, r) => sum + r.feat.steps.length, 0);
	$: coins = waitingCoins(rows);
	$: almost = almostFeatsOf(rows, 3);

	const day = (seconds: number) => (seconds ? new Date(seconds * 1000).toLocaleDateString('zh-CN', { year: 'numeric', month: 'numeric', day: 'numeric' }) : '');
	function claim(list: FeatRow[]) {
		change((s) => void takeFeats(s, list));
		play('chest');
		buzz(40);
	}
	const number = (n: number) => n.toLocaleString('en-US');
</script>

<div class="wrap">
	<section class="g-card top">
		<img src={artUrl('icon-trophy')} alt="" />
		<div>
			<b>{won} / {all} 枚</b>
			<small>以前做过的也算，都补发了。</small>
		</div>
		<button type="button" class="g-btn is-gold" disabled={!coins} on:click={() => claim(rows)}>
			<img src={artUrl('icon-coin')} alt="" />{coins ? `全领 ${number(coins)}` : '都领了'}
		</button>
	</section>

	{#if almost.length}
		<section class="g-card almost" aria-label="快拿到的奖章" data-halo-feats-almost>
			<b>差一点就能拿奖章</b>
			<div class="almost-row">
				{#each almost as item (item.row.feat.id)}
					<button type="button" class="almost-btn" data-halo-feat-almost={item.row.feat.id} on:click={() => { open = item.row.feat.id; play('tap'); }}>
						<MedalView art={artOf(item.row.feat)} tier={item.row.won ? tierOf(item.row.feat, item.row.won - 1) : -1} size={38} />
						<span>
							<b>{item.row.feat.name}</b>
							<small>{number(item.row.value)} / {number(item.next)} {item.row.feat.unit}（{item.pct}%）</small>
						</span>
					</button>
				{/each}
			</div>
		</section>
	{/if}

	<div class="wall">
		{#each known as r (r.feat.id)}
			{@const next = r.feat.steps[r.won]}
			<button type="button" class="feat" on:click={() => { open = r.feat.id; play('tap'); }}>
				<MedalView art={artOf(r.feat)} tier={r.won ? tierOf(r.feat, r.won - 1) : -1} />
				{#if r.waiting.length}<i aria-label="有奖可领"></i>{/if}
				<b>{r.feat.name}</b>
				<span class="g-bar"><i style:width={`${next ? Math.min(100, (r.value / next) * 100) : 100}%`}></i></span>
				<small>{next ? `${number(Math.min(r.value, next))} / ${number(next)}` : '满级了'}</small>
			</button>
		{/each}
	</div>

	<h3>藏起来的 {secret.filter((r) => r.won).length} / {secret.length}</h3>
	<div class="wall">
		{#each secret as r (r.feat.id)}
			<button type="button" class="feat" on:click={() => { open = r.feat.id; play('tap'); }}>
				<MedalView art={artOf(r.feat)} tier={r.won ? 2 : -1} hidden={!r.won} />
				{#if r.waiting.length}<i aria-label="有奖可领"></i>{/if}
				<b>{r.won ? r.feat.name : '？？？'}</b>
				<small>{r.feat.about}</small>
			</button>
		{/each}
	</div>
</div>

{#if row}
	{@const r = row}
	{@const featAction = featActionFor(r.feat.id)}
	<!-- svelte-ignore a11y-click-events-have-key-events a11y-no-static-element-interactions -->
	<div class="g-veil" on:click={(e) => e.target === e.currentTarget && (open = '')}>
		<div class="g-sheet" role="dialog" aria-label={r.won || !r.feat.secret ? r.feat.name : '还没揭开的成就'}>
			<div class="big"><MedalView art={artOf(r.feat)} tier={r.won ? tierOf(r.feat, r.won - 1) : -1} hidden={r.feat.secret && !r.won} size={132} /></div>
			<h3>{r.won || !r.feat.secret ? r.feat.name : '？？？'}</h3>
			{#if r.feat.secret}
				<p>{r.feat.about}</p>
				{#if r.won}<p><small>{day(r.at)} 拿到 · {coinsFor(r.feat, 0)} 星币</small></p>{/if}
			{:else}
				<p>{r.feat.about}：{number(r.value)} {r.feat.unit}</p>
				<ol>
					{#each r.feat.steps as need, i}
						<li class:is-won={i < r.won}>
							<MedalView art={artOf(r.feat)} tier={i < r.won ? i : -1} size={42} />
							<span>{TIERS[i]} · {number(need)} {r.feat.unit}</span>
							<small>{i >= r.won ? `${coinsFor(r.feat, i)} 星币` : r.waiting.includes(i) ? `可领 ${coinsFor(r.feat, i)}` : '领了'}</small>
						</li>
					{/each}
				</ol>
			{/if}
			<div class="g-acts">
				{#if r.waiting.length}<button type="button" class="g-btn is-gold" on:click={() => claim([r])}><img src={artUrl('icon-coin')} alt="" />领 {waitingCoins([r])}</button>{/if}
				{#if featAction?.href && $portGo}
					<button
						type="button"
						class="g-btn is-sky"
						data-halo-feat-go-real={r.feat.id}
						on:click={() => {
							const href = featAction.href;
							open = '';
							if (href) $portGo?.(href);
						}}
					>
						{featAction.label}
					</button>
				{:else if featAction?.place && go}
					<button
						type="button"
						class="g-btn is-sky"
						data-halo-feat-go-port={r.feat.id}
						on:click={() => {
							const place = featAction.place;
							open = '';
							if (place) go?.(place);
						}}
					>
						{featAction.label}
					</button>
				{/if}
				<button type="button" class="g-btn" on:click={() => (open = '')}>好</button>
			</div>
		</div>
	</div>
{/if}

<style>
	.wrap {
		display: grid;
		gap: 14px;
		padding: 14px;
	}
	.top {
		display: flex;
		align-items: center;
		gap: 10px;
	}
	.top > img {
		width: 46px;
		height: 46px;
		object-fit: contain;
	}
	.top > div {
		flex: 1;
		min-width: 0;
	}
	.top b {
		display: block;
		font-size: 17px;
		font-weight: 900;
	}
	.almost {
		display: grid;
		gap: 8px;
		background: #fff6dc;
	}
	.almost > b {
		font-size: 14.5px;
		font-weight: 900;
	}
	.almost-row {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(210px, 100%), 1fr));
		gap: 8px;
	}
	.almost-btn {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 6px 9px;
		border: 2.5px solid var(--ink);
		border-radius: 14px;
		background: var(--paper);
		color: var(--ink);
		text-align: left;
		cursor: pointer;
	}
	.almost-btn span {
		min-width: 0;
	}
	.almost-btn b,
	.almost-btn small {
		display: block;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	h3 {
		margin: 4px 0 -4px;
		font-size: 16px;
		font-weight: 900;
	}
	.wall {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(98px, 1fr));
		gap: 9px;
	}
	.feat {
		position: relative;
		display: grid;
		justify-items: center;
		align-content: start;
		gap: 3px;
		min-width: 0;
		padding: 10px 7px 8px;
		border: 3px solid var(--ink);
		border-radius: 18px;
		background: var(--paper);
		color: var(--ink);
		cursor: pointer;
	}
	.feat b {
		max-width: 100%;
		font-size: 13px;
		font-weight: 850;
		line-height: 1.3;
		text-align: center;
	}
	.feat small {
		font-variant-numeric: tabular-nums;
		line-height: 1.35;
		text-align: center;
	}
	.feat .g-bar {
		width: 88%;
	}
	.feat > i {
		position: absolute;
		top: 7px;
		right: 7px;
		width: 15px;
		height: 15px;
		border: 2px solid var(--ink);
		border-radius: 50%;
		background: var(--coral);
	}
	.big {
		display: grid;
		justify-items: center;
		margin-bottom: 8px;
	}
	ol {
		display: grid;
		gap: 6px;
		margin: 10px 0 0;
		padding: 0;
		list-style: none;
	}
	li {
		display: flex;
		align-items: center;
		gap: 10px;
		text-align: left;
	}
	li span {
		flex: 1;
		font-weight: 800;
	}
	li:not(.is-won) span {
		opacity: 0.6;
	}
	@media (max-width: 400px) {
		.top {
			flex-wrap: wrap;
		}
		.top > div {
			flex-basis: 60%;
		}
		.top button {
			width: 100%;
		}
	}
</style>
