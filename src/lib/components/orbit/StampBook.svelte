<script lang="ts">
	import { artUrl } from './art';
	import { crew } from './orbit';
	import PilotFace from './PilotFace.svelte';
	import { book } from './records';
	import { change, save } from './save';
	import { buzz, play } from './sfx';
	import { EDGES, PAGE_COINS, pageFull, pageOf, SIZE_NOTES, SIZES, special, specials, STAMP_KINDS, stampsWaiting, takeStamps } from './stamps';
	import StampView from './StampView.svelte';
	import { wornOf } from './wear';

	$: pay = stampsWaiting($save, $book);
	$: pieces = [...$book.values()].reduce((sum, n) => sum + n, 0);
	function claim() {
		change((s) => void takeStamps(s, $book));
		play('chest');
		buzz(40);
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

	{#each crew as c, who}
		{@const page = pageOf(who)}
		<section class="g-card page" style:--tint={c.tint} aria-label={`${c.name} 的一页`}>
			<div class="head">
				<PilotFace {who} frame={wornOf($save, 'frame', who)} size={44} />
				<h3>{c.name}</h3>
				<span class="g-tag">{page.filter((one) => $book.has(one.id)).length} / {page.length}</span>
				<small>{pageFull($book, who) ? '集满了' : `集满得 ${PAGE_COINS} 星币和两颗星糖`}</small>
			</div>
			<div class="sheet">
				{#each page as stamp (stamp.id)}<StampView {stamp} copies={$book.get(stamp.id) ?? 0} width="100%" />{/each}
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
		邮票看三样：谁做的，报告几点来的，做了多久（{SIZES.map((size, i) => `${size} ${SIZE_NOTES[i]}`).join('，')}）。同一款攒到 {EDGES[1]} 枚变银边，{EDGES[2]} 枚变金边。
	</p>
</div>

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
</style>
