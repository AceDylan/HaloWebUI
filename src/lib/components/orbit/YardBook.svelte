<script lang="ts">
	// 玩法图鉴: everything that can be used in 星港 and who has been sent to do it.
	import { acts } from './acts';
	import { artUrl } from './art';
	import type { DistrictComboState } from './base-combos';
	import { itemArt } from './base-draw';
	import { buildingOf, levelOf } from './base-data';
	import { num, save } from './save';
	import { bookDone, bookGoals, bookKinds, didKey, nameOfKind } from './wishes';

	/** the kinds that stand somewhere now */
	export let standing: ReadonlySet<string>;
	export let combos: DistrictComboState[] = [];
	export let onPlay: (kind: string) => void;

	type BookFilter = 'all' | 'fresh' | 'standing';
	let filter: BookFilter = 'all';

	$: done = bookDone($save);
	$: next = bookGoals.find((g) => done < g.at);
	$: combosOn = combos.filter((c) => c.active).length;
	// what can be played now and was not yet, first
	$: allRows = bookKinds
		.map((kind) => ({ kind, did: num($save, didKey(kind)), there: standing.has(kind) }))
		.sort((a, b) => Number(b.there && !b.did) - Number(a.there && !a.did) || Number(b.there) - Number(a.there));
	$: freshRows = allRows.filter((r) => r.there && !r.did);
	$: standingRows = allRows.filter((r) => r.there);
	$: rows = filter === 'fresh' ? freshRows : filter === 'standing' ? standingRows : allRows;
	const art = (kind: string) => (kind.startsWith('city-') ? artUrl(`${kind}-3`) : itemArt(kind, Math.max(1, levelOf($save, kind))));
	const nameOf = (kind: string) => buildingOf(kind)?.name ?? nameOfKind(kind);

	function playRandom() {
		const pool = freshRows.length ? freshRows : standingRows;
		if (!pool.length) return;
		const pick = pool[Math.floor(Math.random() * pool.length)];
		if (pick) onPlay(pick.kind);
	}
</script>

{#if combos.length}
	<p class="sum" data-halo-yard-combos><b>主题街区 {combosOn} / {combos.length}</b>，相邻摆放自动触发全港收益加成与首次落成赏。</p>
	<div class="combos">
		{#each combos as c (c.id)}
			<div class="combo-card" class:is-active={c.active} data-halo-yard-combo={c.id}>
				<img src={artUrl(c.art)} alt="" loading="lazy" />
				<span>
					<b>{c.name} <em>+{c.pct}%</em></b>
					<small>{c.active ? (c.claimed ? '已落成生效' : `已落成 · 可领 +${c.coins}`) : c.hint}</small>
				</span>
			</div>
		{/each}
	</div>
{/if}
<div class="book-top">
	<p class="sum"><b>玩过 {done} / {bookKinds.length} 种</b>{next ? `，到 ${next.at} 种得 ${next.coins} 星币` : '，全玩过了'}。点一样，叫人去玩。</p>
	<div class="book-tools">
		<div class="book-tabs" role="group" aria-label="筛选玩法">
			<button type="button" class="tab" class:is-on={filter === 'all'} data-halo-book-filter="all" on:click={() => (filter = 'all')}>全部</button>
			{#if freshRows.length > 0}
				<button type="button" class="tab" class:is-on={filter === 'fresh'} data-halo-book-filter="fresh" on:click={() => (filter = 'fresh')}>未玩过 {freshRows.length}</button>
			{/if}
			<button type="button" class="tab" class:is-on={filter === 'standing'} data-halo-book-filter="standing" on:click={() => (filter = 'standing')}>已摆出 {standingRows.length}</button>
		</div>
		{#if standingRows.length > 0}
			<button type="button" class="rand" data-halo-book-random on:click={playRandom}>
				{freshRows.length > 0 ? '随机尝鲜' : '随机逛逛'}
			</button>
		{/if}
	</div>
</div>
<div class="rows">
	{#each rows as r (r.kind)}
		<button type="button" class="card" class:is-new={r.there && !r.did} disabled={!r.there} on:click={() => onPlay(r.kind)}>
			<img src={art(r.kind)} alt="" loading="lazy" />
			<b>{acts[r.kind].name}</b>
			<small>{r.there ? (r.did ? `${nameOf(r.kind)} · ${r.did} 次` : `${nameOf(r.kind)} · 没玩过`) : `${nameOf(r.kind)} · 还没摆`}</small>
		</button>
	{/each}
</div>

<style>
	.sum {
		margin: 0;
		padding: 10px 14px 0;
		font-size: 13px;
	}
	.combos {
		display: flex;
		gap: 8px;
		padding: 7px 12px 2px;
		overflow-x: auto;
		overscroll-behavior: contain;
	}
	.combo-card {
		display: flex;
		flex: none;
		align-items: center;
		gap: 7px;
		width: 215px;
		padding: 6px 8px;
		border: 2.5px solid var(--ink);
		border-radius: 14px;
		background: var(--paper);
		opacity: 0.72;
	}
	.combo-card.is-active {
		background: #dcf8e8;
		opacity: 1;
	}
	.combo-card img {
		flex: none;
		width: 38px;
		height: 38px;
		object-fit: contain;
	}
	.combo-card span {
		min-width: 0;
		text-align: left;
	}
	.combo-card b {
		display: block;
		font-size: 12.5px;
	}
	.combo-card em {
		padding: 0 4px;
		border-radius: 99px;
		background: var(--gold);
		font-size: 10.5px;
		font-style: normal;
	}
	.combo-card small {
		display: block;
		font-size: 11px;
		text-align: left;
		line-height: 1.25;
	}
	.book-top {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 6px 10px;
		padding: 10px 14px 0;
	}
	.book-top .sum {
		padding: 0;
	}
	.book-tools {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
	}
	.book-tabs {
		display: inline-flex;
		gap: 4px;
	}
	.tab,
	.rand {
		min-height: 28px;
		padding: 0 9px;
		border: 2px solid var(--ink);
		border-radius: 999px;
		background: var(--paper);
		color: var(--ink);
		font: inherit;
		font-size: 11.5px;
		font-weight: 800;
		cursor: pointer;
	}
	.tab.is-on {
		background: #dceeff;
	}
	.rand {
		background: var(--gold);
	}
	.rows {
		display: grid;
		grid-auto-columns: 122px;
		grid-auto-flow: column;
		grid-template-rows: repeat(2, auto);
		gap: 8px;
		padding: 8px 12px 2px;
		overflow-x: auto;
		overscroll-behavior: contain;
	}
	.card {
		display: grid;
		justify-items: center;
		padding: 5px 4px;
		border: 3px solid var(--ink);
		border-radius: 16px;
		background: var(--paper);
		color: var(--ink);
		font: inherit;
		cursor: pointer;
	}
	.card.is-new {
		background: #ffe9a8;
	}
	.card:disabled {
		opacity: 0.5;
		cursor: default;
	}
	img {
		width: 64px;
		height: 46px;
		object-fit: contain;
	}
	b {
		font-size: 12.5px;
	}
	small {
		font-size: 11px;
		text-align: center;
	}
	@media (max-height: 640px) {
		.rows {
			grid-template-rows: auto;
		}
	}
</style>
