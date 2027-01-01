<script lang="ts">
	// A medal: its picture in a rim of copper, silver, gold, all colours, stars or flame; grey until it is won.
	import { artUrl } from './art';

	export let art: string;
	/** 0–5; -1: not won */
	export let tier = -1;
	/** not won, and nobody says what it is */
	export let hidden = false;
	export let size = 76;
</script>

<span class="medal" class:is-off={tier < 0} style:--s={`${size}px`} style:--rim={['#d08a52', '#c3cfdf', '#ffc83d', ''][tier] ?? ''} class:is-all={tier === 3} class:is-star={tier === 4} class:is-myth={tier >= 5}>
	{#if hidden}<b>？</b>{:else}<img src={artUrl(art)} alt="" loading="lazy" />{/if}
</span>

<style>
	.medal {
		position: relative;
		display: grid;
		flex: none;
		place-items: center;
		width: var(--s);
		height: var(--s);
		border: max(2px, calc(var(--s) * 0.035)) solid #2a1440;
		border-radius: 50%;
		background: radial-gradient(circle, #fffdf8 0 56%, #2a1440 57% 60%, var(--rim) 61%);
	}
	.is-all {
		background:
			radial-gradient(circle, #fffdf8 0 56%, #2a1440 57% 60%, transparent 61%),
			conic-gradient(#ff7d5c, #ffc83d, #46d39a, #55bdff, #9a7bf0, #ff8fc7, #ff7d5c);
	}
	.is-star {
		background:
			radial-gradient(circle, #fffdf8 0 56%, #2a1440 57% 60%, transparent 61%),
			repeating-conic-gradient(#fff6cf 0 7deg, #2f4bd8 7deg 30deg, #6d3ff0 30deg 45deg);
	}
	.is-myth {
		background:
			radial-gradient(circle, #fff6cf 0 56%, #2a1440 57% 60%, transparent 61%),
			repeating-conic-gradient(#ffe27a 0 10deg, #ff5a3c 10deg 22deg, #b3124f 22deg 30deg);
		box-shadow: 0 0 calc(var(--s) * 0.16) #ffb23d;
	}
	.is-off {
		border-color: #9d8fae;
		background: radial-gradient(circle, #f2e9dc 0 56%, #b9adc6 57% 60%, #ddd3e4 61%);
	}
	img {
		width: 78%;
		height: 78%;
		object-fit: contain;
	}
	.is-off img {
		opacity: 0.3;
		filter: grayscale(1);
	}
	b {
		color: #9d8fae;
		font-size: calc(var(--s) * 0.4);
		font-weight: 900;
	}
</style>
