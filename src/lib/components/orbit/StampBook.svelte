<script lang="ts">
	import { config, models, user } from '$lib/stores';
	import { hermesModelSelection } from '$lib/utils/hermes';
	import { artUrl } from './art';
	import { crew } from './orbit';
	import PilotFace from './PilotFace.svelte';
	import { dispatchFromPort, PILOT_RUNNER_CMD } from './port-ops';
	import { book } from './records';
	import { change, save } from './save';
	import { buzz, play } from './sfx';
	import { EDGES, PAGE_COINS, pageFull, pageOf, SIZE_NOTES, SIZES, special, specials, STAMP_KINDS, stampsWaiting, takeStamps, type Stamp } from './stamps';
	import { claimStampSet, stampSetsOf, type StampSet } from './stamp-sets';
	import StampView from './StampView.svelte';
	import { portGo } from './ui';
	import { wornOf } from './wear';

	const admin = $user?.role === 'admin';
	function dispatchPilot(who: number) {
		const cmd = PILOT_RUNNER_CMD[who];
		if (!cmd || !$portGo) return;
		const hm = hermesModelSelection($models as never, $config?.hermes_agent_model_ids);
		play('tap');
		void dispatchFromPort(
			{ to: 'chat', text: cmd, models: hm ? [hm] : [], ownerId: $user?.id },
			{ go: $portGo }
		);
	}

	let picked: Stamp | null = null;
	$: pay = stampsWaiting($save, $book);
	$: pieces = [...$book.values()].reduce((sum, n) => sum + n, 0);
	$: sets = stampSetsOf($save, $book);
	function claim() {
		change((s) => void takeStamps(s, $book));
		play('chest');
		buzz(40);
	}
	function claimSet(set: StampSet) {
		let ok = false;
		change((s) => {
			ok = claimStampSet(s, set, $book);
		});
		if (!ok) return play('no');
		play('win');
		buzz(35);
	}
	function inspect(stamp: Stamp) {
		if (!($book.get(stamp.id) ?? 0)) return;
		picked = stamp;
		play('tap');
	}
</script>

<div class="wrap">
	<section class="g-card top">
		<img src={artUrl('feat-stamps')} alt="" />
		<div>
			<b>{$book.size} / {STAMP_KINDS} 款</b>
			<small>共 {pieces} 枚。2027 年起每个任务一枚，接着做的算同一个。</small>
		</div>
		<button type="button" class="g-btn is-gold" disabled={!pay.coins} on:click={claim}>
			<img src={artUrl('icon-coin')} alt="" />{pay.coins ? `新邮票 ${pay.coins}` : '都领了'}
		</button>
	</section>

	<section class="g-card sets" aria-label="跨伙伴专题邮集" data-halo-stamp-sets>
		<h3>专题邮集</h3>
		<div class="set-grid">
			{#each sets as row (row.set.id)}
				<div class="set-row" class:is-full={row.complete} data-halo-stamp-set={row.set.id}>
					<div>
						<b>{row.set.name}</b> <span class="g-tag">{row.done}/{row.set.need}</span>
						<small>{row.set.note}</small>
					</div>
					{#if row.complete && !row.claimed}
						<button type="button" class="g-btn is-small is-gold" data-halo-stamp-set-claim={row.set.id} on:click={() => claimSet(row.set)}>
							领 +{row.set.coins}
						</button>
					{:else if row.claimed}
						<span class="g-tag">已领赏</span>
					{:else}
						<span class="g-tag">+{row.set.coins}</span>
					{/if}
				</div>
			{/each}
		</div>
	</section>

	{#each crew as c, who}
		{@const page = pageOf(who)}
		<section class="g-card page" style:--tint={c.tint} aria-label={`${c.name} 的一页`}>
			<div class="head">
				<PilotFace {who} frame={wornOf($save, 'frame', who)} size={44} />
				<h3>{c.name}</h3>
				<span class="g-tag">{page.filter((one) => $book.has(one.id)).length} / {page.length}</span>
				<small>{pageFull($book, who) ? '集满了' : `集满得 ${PAGE_COINS} 星币和两颗星糖`}</small>
				{#if admin && $portGo}
					<button
						type="button"
						class="g-btn is-small is-sky"
						data-halo-stamp-dispatch={who}
						title={`派 ${c.name} 出勤一件真任务（预填不自动发）`}
						on:click={() => dispatchPilot(who)}
					>
						派它出勤 ›
					</button>
				{/if}
			</div>
			<div class="sheet">
				{#each page as stamp (stamp.id)}
					<button type="button" class="st-btn" disabled={!($book.get(stamp.id) ?? 0)} on:click={() => inspect(stamp)}>
						<StampView {stamp} copies={$book.get(stamp.id) ?? 0} width="100%" />
					</button>
				{/each}
			</div>
		</section>
	{/each}

	<section class="g-card page" style:--tint="#ffe3a3" aria-label="特别的一页">
		<div class="head">
			<h3>纪念票</h3>
			<span class="g-tag">{specials.filter((one) => $book.has(one.id)).length} / {specials.length}</span>
		</div>
		<div class="rare">
			{#each specials as one (one.id)}
				<div>
					<StampView stamp={special(one.id)} copies={$book.get(one.id) ?? 0} width="100%" />
					<small>{one.how}</small>
				</div>
			{/each}
		</div>
	</section>
	<p>
		邮票看三样：谁做的，报告几点来的，做了多久（{SIZES.map((size, i) => `${size} ${SIZE_NOTES[i]}`).join('，')}）。同一款攒到 {EDGES[1]} 枚变银边，{EDGES[2]} 枚变金边。点已集到的邮票可看详情。
	</p>
</div>

{#if picked}
	{@const copies = $book.get(picked.id) ?? 0}
	<!-- svelte-ignore a11y-click-events-have-key-events a11y-no-static-element-interactions -->
	<div class="g-veil" on:click={(e) => e.target === e.currentTarget && (picked = null)}>
		<div class="g-sheet st-detail" role="dialog" aria-label={picked.name} data-halo-stamp-detail>
			<div class="st-big"><StampView stamp={picked} {copies} width="144px" /></div>
			<h3>{picked.name}</h3>
			<p>已收藏 <b>{copies}</b> 枚 · {#if copies >= EDGES[2]}金边珍藏{:else if copies >= EDGES[1]}银边（再 {EDGES[2] - copies} 枚升金边）{:else}普通纸边（再 {EDGES[1] - copies} 枚升银边）{/if}</p>
			<div class="g-acts"><button type="button" class="g-btn is-gold" on:click={() => (picked = null)}>好</button></div>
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
		width: 50px;
		height: 50px;
		object-fit: contain;
	}
	.top > div {
		flex: 1;
		min-width: 0;
	}
	.top b {
		display: block;
		font-size: 16px;
		font-weight: 900;
	}
	.page {
		background: color-mix(in srgb, var(--tint) 46%, var(--paper));
	}
	.head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 4px 9px;
		margin-bottom: 12px;
	}
	.head small {
		margin-left: auto;
	}
	h3 {
		margin: 0;
		font-size: 16px;
		font-weight: 900;
	}
	.sheet,
	.rare {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: 16px 15px;
		padding: 4px;
	}
	.rare small {
		display: block;
		margin-top: 7px;
		line-height: 1.35;
		text-align: center;
	}
	@media (min-width: 600px) {
		.sheet {
			grid-template-columns: repeat(6, minmax(0, 1fr));
		}
		.rare {
			grid-template-columns: repeat(5, minmax(0, 1fr));
		}
	}
	p {
		margin: 0;
		color: var(--soft);
		font-size: 12.5px;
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
	.sets {
		display: grid;
		gap: 8px;
		background: #fff7df;
	}
	.set-grid {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(220px, 100%), 1fr));
		gap: 8px;
	}
	.set-row {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 6px 9px;
		border: 2px solid var(--ink);
		border-radius: 13px;
		background: var(--paper);
	}
	.set-row.is-full {
		background: #d9fbe9;
	}
	.set-row > div {
		flex: 1;
		min-width: 0;
	}
	.set-row b {
		font-weight: 900;
	}
	.set-row small {
		display: block;
		line-height: 1.3;
	}
	.st-btn {
		padding: 0;
		border: 0;
		background: none;
		cursor: pointer;
	}
	.st-btn:disabled {
		cursor: default;
	}
	.st-big {
		display: grid;
		justify-items: center;
		margin-bottom: 8px;
	}
</style>
