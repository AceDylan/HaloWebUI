<script lang="ts">
	// Everything ever caught, swimming together, and the coins visitors leave.
	import { onDestroy, onMount } from 'svelte';
	import { artUrl, fitCanvas, loadArt } from './art';
	import { caughtOf, speciesOf, takeTank, TANK_HOURS, tankCoins, tankRate } from './fishing-data';
	import { drawTank, type Resident } from './fishing-draw';
	import { dayKey, hash, seeded, shuffle } from './rand';
	import { change, num, save } from './save';
	import { buzz, play } from './sfx';

	export let zone: number;
	export let onClose: () => void;

	const MOST = 40;
	let canvas: HTMLCanvasElement;
	let frame = 0;
	let picked = '';
	let now = Date.now();
	let all: Resident[] = [];

	$: rate = tankRate($save);
	$: waiting = tankCoins($save, now);
	$: chosen = speciesOf(picked);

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
		if (picked) play('tap');
	}

	onMount(() => {
		const ctx = canvas.getContext('2d', { alpha: false });
		const pictures = new Map<string, HTMLImageElement>();
		let sea: HTMLImageElement | null = null;
		void loadArt(`sea-${zone}`).then((img) => (sea = img));
		// so many at once and no more: the others have their turn another day
		const mine = shuffle(caughtOf($save), seeded(hash(dayKey()))).slice(0, MOST);
		all = mine.map((s, i) => {
			const rand = seeded(hash(s.id));
			void loadArt(`fish-${s.id}`).then((img) => img && pictures.set(s.id, img));
			const size = Math.min(1, Math.log2(num($save, `cm.${s.id}`) + 1) / 9);
			return {
				id: s.id,
				x: 0.08 + rand() * 0.84,
				y: 0.14 + ((i + 0.5) / mine.length) * 0.62,
				dir: rand() < 0.5 ? 1 : -1,
				speed: 0.012 + rand() * 0.026,
				len: 44 + size * 74,
				at: rand() * 9
			};
		});
		let last = performance.now();
		const loop = (t: number) => {
			frame = requestAnimationFrame(loop);
			const dt = Math.min(0.05, (t - last) / 1000);
			last = t;
			if (!ctx) return;
			for (const r of all) {
				r.x += r.dir * r.speed * dt * (picked === r.id ? 0.2 : 1);
				if (r.x < 0.05) r.dir = 1;
				else if (r.x > 0.95) r.dir = -1;
			}
			const size = fitCanvas(canvas, 1.75);
			drawTank(ctx, sea, pictures, all, size.w, size.h, size.dpr, t / 1000, picked);
		};
		frame = requestAnimationFrame(loop);
		const clock = setInterval(() => (now = Date.now()), 10_000);
		return () => clearInterval(clock);
	});
	onDestroy(() => cancelAnimationFrame(frame));
</script>

<section class="tank" aria-label="水族馆">
	<canvas bind:this={canvas} on:pointerdown={tap}></canvas>
	<div class="till">
		<button type="button" class="g-btn is-gold" disabled={waiting < 1} on:click={collect}>
			<img src={artUrl('icon-coin')} alt="星币" />收门票 {waiting}
		</button>
		<small>{caughtOf($save).length} 种鱼，每小时 {Math.round(rate)} 星币，最多攒 {TANK_HOURS} 小时</small>
	</div>
	<button type="button" class="g-btn is-small shut" on:click={onClose}>回去钓鱼</button>
	{#if chosen}
		<div class="about" role="status">
			<b>{chosen.name}</b> 最大 {num($save, `cm.${chosen.id}`)} 厘米 · 钓到 {num($save, `fish.${chosen.id}`)} 条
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
		display: grid;
		justify-items: start;
		gap: 9px;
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
</style>
