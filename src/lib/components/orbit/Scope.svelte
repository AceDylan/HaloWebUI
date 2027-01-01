<script lang="ts">
	// The observatory: a few looks a day; stars found three times make a constellation.
	import { artUrl } from './art';
	import { constellations, levelOf, looksOf, STARS_NEED } from './base-data';
	import { dayKey, hash, seeded } from './rand';
	import { add, addToday, change, earn, num, save, today } from './save';
	import { play } from './sfx';

	export let onClose: () => void;

	const day = dayKey();
	let got: { id: string; coins: number; whole: boolean } | null = null;

	$: looks = looksOf(levelOf($save, 'scope'));
	$: used = today($save, 'scope');
	$: whole = constellations.filter((c) => num($save, `sky.${c.id}`) >= STARS_NEED).length;

	/** Rather one begun than a new one, never one that is whole while others are not. */
	function look() {
		if (used >= looks) return play('no');
		const rand = seeded(hash(`scope.${day}.${used}`));
		const open = constellations.filter((c) => num($save, `sky.${c.id}`) < STARS_NEED);
		const begun = open.filter((c) => num($save, `sky.${c.id}`) > 0);
		const from = begun.length && rand() < 0.6 ? begun : open.length ? open : constellations;
		const one = from[Math.floor(rand() * from.length)];
		const done = num($save, `sky.${one.id}`) + 1 === STARS_NEED;
		const coins = Math.round((done ? 400 : 50 + Math.floor(rand() * 60)) * (1 + levelOf($save, 'scope') * 0.05));
		change((s) => {
			add(s, `sky.${one.id}`);
			addToday(s, 'scope');
			earn(s, coins);
			if (done) add(s, 'candy.in', 2);
		});
		got = { id: one.id, coins, whole: done };
		play(done ? 'win' : 'gem');
	}
	const path = (dots: number[][]) => dots.map((d) => d.join(',')).join(' ');
</script>

<div class="g-veil">
	<div class="g-sheet scope" role="dialog" aria-label="观星台">
		<div class="cap"><h3>观星台</h3><span class="g-tag">星座 {whole} / {constellations.length}</span><button type="button" class="g-x" aria-label="关闭" on:click={onClose}>×</button></div>
		<div class="sky" style:background-image={`url(${artUrl('space-2')})`}>
			{#if got}
				{@const c = constellations.find((one) => one.id === got?.id)}
				{#if c}
					<svg viewBox="0 0 100 100" aria-hidden="true">
						{#if got.whole}<polyline points={path(c.dots)} />{/if}
						{#each c.dots as [x, y], i}<circle cx={x} cy={y} r={i % 2 ? 1.6 : 2.4} class:is-dim={!got.whole && i % STARS_NEED >= num($save, `sky.${c.id}`)} />{/each}
					</svg>
					<p><b>{got.whole ? `认出了「${c.name}」` : `「${c.name}」又亮了几颗`}</b> +{got.coins} 星币{got.whole ? '，两颗星糖' : ''}<br />{got.whole ? c.line : `再看到 ${Math.max(0, STARS_NEED - num($save, `sky.${c.id}`))} 次就能连起来`}</p>
				{/if}
			{:else}<p>对准天上，看看今晚是谁先亮。</p>{/if}
		</div>
		<div class="g-acts"><button type="button" class="g-btn is-gold" disabled={used >= looks} on:click={look}>{used >= looks ? '今晚看完了，明天再来' : `看一眼（还有 ${looks - used} 次）`}</button></div>
		<div class="book">
			{#each constellations as c (c.id)}
				{@const n = num($save, `sky.${c.id}`)}
				<div class:is-new={!n} title={n >= STARS_NEED ? c.line : ''}>
					<svg viewBox="0 0 100 100" aria-hidden="true">{#if n >= STARS_NEED}<polyline points={path(c.dots)} />{/if}{#if n}{#each c.dots as [x, y], i}<circle cx={x} cy={y} r="3.4" class:is-dim={n < STARS_NEED && i % STARS_NEED >= n} />{/each}{/if}</svg>
					<b>{n >= STARS_NEED ? c.name : n ? `${n} / ${STARS_NEED}` : '?'}</b>
				</div>
			{/each}
		</div>
	</div>
</div>

<style>
	.scope {
		width: min(600px, 100%);
	}
	.cap {
		display: flex;
		align-items: center;
		gap: 10px;
	}
	.cap .g-x {
		margin-left: auto;
	}
	.sky {
		display: grid;
		place-items: center;
		min-height: 230px;
		margin-top: 6px;
		border: 3px solid var(--ink);
		border-radius: 18px;
		background-size: 380px;
		color: #fff;
	}
	.sky svg {
		width: 170px;
	}
	.sky p {
		margin: 0 12px 10px;
		text-shadow: 0 1px 3px #000;
	}
	polyline {
		fill: none;
		stroke: #ffe28a;
		stroke-width: 1.6;
	}
	circle {
		fill: #fff6cf;
	}
	circle.is-dim {
		opacity: 0.25;
	}
	.book {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(82px, 1fr));
		gap: 8px;
		margin-top: 14px;
	}
	.book div {
		padding: 4px;
		border: 3px solid var(--ink);
		border-radius: 14px;
		background: #2b1c66;
		color: #fff;
		font-size: 12px;
	}
	.book div.is-new {
		opacity: 0.45;
	}
	.book svg {
		display: block;
		width: 56px;
		height: 50px;
		margin: auto;
	}
</style>
