<script lang="ts">
	// Everything ever caught, swimming together, and the coins visitors leave.
	import { onDestroy, onMount } from 'svelte';
	import { artUrl, fitCanvas, loadArt } from './art';
	import { caughtOf, speciesOf, takeTank, TANK_HOURS, tankCoins, tankRate } from './fishing-data';
	import { drawTank, type Resident } from './fishing-draw';
	import { dayKey, hash, seeded, shuffle } from './rand';
	import { addToday, change, earn, num, save, today } from './save';
	import { buzz, play } from './sfx';
	import {
		claimTankStar,
		featuredFishIdOf,
		TANK_EXHIBITS,
		TANK_STAR_COINS,
		tankExhibitsOf,
		tankStarClaimed
	} from './tank-exhibits';

	export let zone: number;
	export let onClose: () => void;

	const MOST = 40;
	const FEED_COINS = 30;
	let canvas: HTMLCanvasElement;
	let frame = 0;
	let picked = '';
	let shinyOnly = false;
	let exhibitFilter = '';
	let now = Date.now();
	let all: Resident[] = [];
	let feed: { x: number; y: number; left: number } | null = null;
	let note = '';
	let noteTimer: ReturnType<typeof setTimeout>;
	const pictures = new Map<string, HTMLImageElement>();

	$: caught = caughtOf($save);
	$: shinyCount = caught.filter((s) => num($save, `shiny.${s.id}`) > 0).length;
	$: exhibits = tankExhibitsOf($save);
	$: starId = featuredFishIdOf(caught.map((c) => c.id));
	$: starFish = starId ? speciesOf(starId) : undefined;
	$: starDone = tankStarClaimed($save);
	$: fedToday = today($save, 'tank.feed') > 0;
	$: rate = tankRate($save);
	$: waiting = tankCoins($save, now);
	$: chosen = speciesOf(picked);
	$: chosenShiny = chosen ? num($save, `shiny.${chosen.id}`) > 0 : false;

	function tell(text: string) {
		note = text;
		clearTimeout(noteTimer);
		noteTimer = setTimeout(() => (note = ''), 2400);
	}

	function populate(onlyShiny: boolean, exhibitId = exhibitFilter) {
		const base = caughtOf($save);
		const ex = exhibitId ? TANK_EXHIBITS.find((e) => e.id === exhibitId) : null;
		let list = ex ? base.filter((s) => ex.fish.includes(s.id)) : base;
		if (onlyShiny) list = list.filter((s) => num($save, `shiny.${s.id}`) > 0);
		let mine = shuffle(list, seeded(hash(dayKey()))).slice(0, MOST);
		// Ensure today's featured star fish is swimming when unfiltered and caught.
		if (!onlyShiny && !exhibitId && starId && !mine.some((s) => s.id === starId)) {
			const hit = base.find((s) => s.id === starId);
			if (hit) mine = [hit, ...mine.slice(0, MOST - 1)];
		}
		all = mine.map((s, i) => {
			const rand = seeded(hash(s.id));
			if (!pictures.has(s.id)) void loadArt(`fish-${s.id}`).then((img) => img && pictures.set(s.id, img));
			const size = Math.min(1, Math.log2(num($save, `cm.${s.id}`) + 1) / 9);
			return {
				id: s.id,
				x: 0.08 + rand() * 0.84,
				y: 0.14 + ((i + 0.5) / Math.max(1, mine.length)) * 0.62,
				dir: rand() < 0.5 ? 1 : -1,
				speed: 0.012 + rand() * 0.026,
				len: 44 + size * 74,
				at: rand() * 9
			};
		});
	}

	function toggleShiny() {
		shinyOnly = !shinyOnly;
		picked = '';
		populate(shinyOnly, exhibitFilter);
		play('tap');
	}
	function pickExhibit(id: string) {
		exhibitFilter = exhibitFilter === id ? '' : id;
		picked = '';
		populate(shinyOnly, exhibitFilter);
		play('tap');
	}
	function checkInStar() {
		if (!starId || !starFish) return;
		if (exhibitFilter || shinyOnly) {
			exhibitFilter = '';
			shinyOnly = false;
			populate(false, '');
		}
		picked = starId;
		let bonus = 0;
		change((s) => {
			bonus = claimTankStar(s);
		});
		if (bonus) {
			play('coin');
			buzz(25);
			tell(`今日招牌鱼「${starFish.name}」引来满堂围观！+${bonus} 星币`);
		} else {
			play('tap');
			tell(`今日招牌鱼「${starFish.name}」正游在展缸里呢`);
		}
	}

	function scatterFeed() {
		if (!all.length) return play('no');
		feed = { x: 0.35 + Math.random() * 0.3, y: 0.34 + Math.random() * 0.24, left: 4 };
		if (!fedToday) {
			change((s) => {
				addToday(s, 'tank.feed');
				earn(s, FEED_COINS);
			});
			play('coin');
			buzz(20);
			tell(`鱼群围过来抢食啦！今日投喂 +${FEED_COINS} 星币`);
		} else {
			play('gem');
			tell('鱼群围过来抢食啦！');
		}
	}

	function collect() {
		if (waiting < 1) return;
		const coins = waiting;
		change((s) => takeTank(s, coins));
		now = Date.now();
		play('coin');
		buzz(30);
	}

	function tap(e: PointerEvent) {
		const box = canvas.getBoundingClientRect();
		const x = e.clientX - box.left;
		const y = e.clientY - box.top;
		let best = 60;
		picked = '';
		for (const r of all) {
			const d = Math.hypot(r.x * box.width - x, r.y * box.height - y);
			if (d < Math.max(best, 0) && d < r.len * 0.7) {
				best = d;
				picked = r.id;
			}
		}
		if (picked) {
			if (picked === starId && !starDone) checkInStar();
			else play('tap');
		}
	}

	onMount(() => {
		const ctx = canvas.getContext('2d', { alpha: false });
		let sea: HTMLImageElement | null = null;
		void loadArt(`sea-${zone}`).then((img) => (sea = img));
		populate(false);
		let last = performance.now();
		const loop = (t: number) => {
			frame = requestAnimationFrame(loop);
			const dt = Math.min(0.05, (t - last) / 1000);
			last = t;
			if (feed) {
				feed.left = Math.max(0, feed.left - dt);
				if (feed.left <= 0) feed = null;
			}
			if (!ctx) return;
			for (const r of all) {
				if (feed) {
					const dx = feed.x - r.x;
					const dy = feed.y - r.y;
					if (Math.abs(dx) > 0.03) r.dir = dx > 0 ? 1 : -1;
					r.x += Math.sign(dx) * Math.min(Math.abs(dx), dt * 0.14);
					r.y += Math.sign(dy) * Math.min(Math.abs(dy), dt * 0.09);
				} else {
					r.x += r.dir * r.speed * dt * (picked === r.id ? 0.2 : 1);
					if (r.x < 0.05) r.dir = 1;
					else if (r.x > 0.95) r.dir = -1;
				}
			}
			const size = fitCanvas(canvas, 1.75);
			drawTank(ctx, sea, pictures, all, size.w, size.h, size.dpr, t / 1000, picked, feed);
		};
		frame = requestAnimationFrame(loop);
		const clock = setInterval(() => (now = Date.now()), 10_000);
		return () => clearInterval(clock);
	});
	onDestroy(() => {
		cancelAnimationFrame(frame);
		clearTimeout(noteTimer);
	});
</script>

<section class="tank" aria-label="水族馆" data-halo-tank>
	<canvas bind:this={canvas} on:pointerdown={tap}></canvas>
	<div class="till">
		<div class="till-acts">
			<button type="button" class="g-btn is-gold" disabled={waiting < 1} on:click={collect}>
				<img src={artUrl('icon-coin')} alt="星币" />收门票 {waiting}
			</button>
			<button type="button" class="g-btn is-small is-mint" disabled={!all.length} data-halo-tank-feed on:click={scatterFeed}>
				{fedToday ? '撒星粮' : `撒星粮 +${FEED_COINS}`}
			</button>
			{#if shinyCount > 0}
				<button type="button" class="g-btn is-small" class:is-sky={shinyOnly} aria-pressed={shinyOnly} data-halo-tank-shiny-only on:click={toggleShiny}>
					{shinyOnly ? `全部 (${caught.length})` : `只看闪光 (${shinyCount})`}
				</button>
			{/if}
			{#if starFish}
				<button type="button" class="g-btn is-small" class:is-gold={!starDone} data-halo-tank-star={starFish.id} on:click={checkInStar}>
					★ 招牌鱼·{starFish.name}{starDone ? '' : ` +${TANK_STAR_COINS}`}
				</button>
			{/if}
		</div>
		{#if caught.length > 0}
			<div class="exhibits" role="group" aria-label="生态展缸" data-halo-tank-exhibits>
				{#each exhibits.rows as row (row.exhibit.id)}
					<button
						type="button"
						class="ex-pill"
						class:is-open={row.tier === 'open'}
						class:is-gold={row.tier === 'gold'}
						aria-pressed={exhibitFilter === row.exhibit.id}
						data-halo-tank-exhibit={row.exhibit.id}
						title={`${row.exhibit.note}（集齐 ${row.exhibit.openAt} 种 +${row.exhibit.openPct}%，全齐 +${row.exhibit.goldPct}%）`}
						on:click={() => pickExhibit(row.exhibit.id)}
					>
						{row.exhibit.name} {row.count}/{row.total}{#if row.pct} +{row.pct}%{/if}
					</button>
				{/each}
			</div>
		{/if}
		<small>{caught.length} 种鱼{shinyCount ? `（含 ${shinyCount} 闪光）` : ''}{exhibits.totalPct ? ` · 展缸加成 +${exhibits.totalPct}%` : ''} · 每小时 {Math.round(rate)} 星币 · 最多攒 {TANK_HOURS} 小时</small>
	</div>
	<button type="button" class="g-btn is-small shut" on:click={onClose}>回去钓鱼</button>
	{#if note}<div class="feed-note" role="status" data-halo-tank-note>{note}</div>{/if}
	{#if chosen}
		<div class="about" role="status">
			<b>{chosen.name}</b>{#if chosenShiny} <span class="g-tag is-shiny" data-halo-tank-chosen-shiny>✦ 闪光已收</span>{/if} 最大 {num($save, `cm.${chosen.id}`)} 厘米 · 钓到 {num($save, `fish.${chosen.id}`)} 条
			<small>{chosen.note}</small>
		</div>
	{:else if !all.length}
		<div class="about">还没有住客，钓上来的第一条会住进来。</div>
	{/if}
</section>

<style>
	.tank {
		position: absolute;
		inset: 0;
		z-index: 10;
		background: #0c3f7a;
	}
	canvas {
		display: block;
		width: 100%;
		height: 100%;
	}
	.till {
		position: absolute;
		top: 10px;
		left: 10px;
		right: 104px;
		display: grid;
		justify-items: start;
		gap: 7px;
	}
	.till-acts {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
	}
	.exhibits {
		display: flex;
		flex-wrap: wrap;
		gap: 4px;
	}
	.ex-pill {
		padding: 2px 8px;
		border: 2px solid var(--ink);
		border-radius: 999px;
		background: rgba(255, 253, 248, 0.88);
		color: var(--ink);
		font-size: 11px;
		font-weight: 850;
		cursor: pointer;
	}
	.ex-pill.is-open {
		background: #c9f5df;
	}
	.ex-pill.is-gold {
		background: #ffe38e;
	}
	.ex-pill[aria-pressed='true'] {
		outline: 2.5px solid #55bdff;
	}
	.till small {
		padding: 2px 10px;
		border-radius: 999px;
		background: rgba(36, 16, 62, 0.72);
		color: #fff;
	}
	.shut {
		position: absolute;
		top: 12px;
		right: 10px;
	}
	.feed-note {
		position: absolute;
		top: 50%;
		left: 50%;
		max-width: calc(100% - 32px);
		padding: 6px 16px;
		border: 3px solid var(--ink);
		border-radius: 999px;
		background: var(--gold);
		color: var(--ink);
		font-size: 13px;
		font-weight: 850;
		transform: translate(-50%, -50%);
		pointer-events: none;
	}
	.about {
		position: absolute;
		right: 14px;
		bottom: 14px;
		left: 14px;
		width: fit-content;
		max-width: 480px;
		margin: auto;
		padding: 8px 16px;
		border: 3px solid var(--ink);
		border-radius: 16px;
		background: var(--paper);
	}
	.about small {
		display: block;
	}
	.is-shiny {
		background: #ffe48a;
	}
</style>
