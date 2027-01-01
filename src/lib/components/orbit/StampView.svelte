<script lang="ts">
	// One stamp: the picture on perforated paper, whose edge turns silver and gold with the copies.
	import { artUrl } from './art';
	import { edgeOf, type Stamp } from './stamps';

	export let stamp: Stamp;
	/** 0: only its place in the book */
	export let copies = 1;
	/** CSS px, or any width */
	export let width = '96px';
	/** the line below the picture; without it, small ones are only the picture */
	export let words = true;

	const sizeColors = ['#46d39a', '#55bdff', '#ff7d5c'];
</script>

<span
	class="stamp"
	class:is-empty={!copies}
	class:is-bare={!words}
	style:width
	style:--paper={['#fffdf8', '#d5deea', '#ffd45e'][edgeOf(Math.max(1, copies))]}
	style:--size={stamp.special ? '#ffc83d' : sizeColors[stamp.size]}
	title={words ? undefined : `邮票「${stamp.name}」`}
>
	<img src={artUrl(stamp.art)} alt={words ? '' : `邮票「${stamp.name}」`} loading="lazy" />
	{#if words}<span class="name">{stamp.name}</span>{/if}
	{#if copies > 1}<em>×{copies}</em>{/if}
</span>

<style>
	.stamp {
		--hole: 8px;
		position: relative;
		isolation: isolate;
		display: inline-block;
		flex: none;
		padding: 5px 5px 3px;
		background: var(--paper);
		color: #2a1440;
		filter: drop-shadow(0 1.5px 1.5px rgba(42, 20, 64, 0.34));
	}
	/* the perforated edge: rows of dots that stand out half their width */
	.stamp::before {
		position: absolute;
		inset: calc(var(--hole) / -2);
		z-index: -1;
		background: radial-gradient(circle closest-side, var(--paper) 88%, transparent 92%) center / var(--hole) var(--hole) round;
		content: '';
	}
	img {
		display: block;
		width: 100%;
		aspect-ratio: 1;
		object-fit: cover;
	}
	.stamp:not(.is-bare) img {
		box-shadow: 0 3px 0 var(--size);
	}
	.name {
		display: block;
		padding-top: 6px;
		overflow: hidden;
		font-size: 11px;
		font-weight: 800;
		line-height: 1.45;
		text-align: center;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	em {
		position: absolute;
		top: 1px;
		right: 1px;
		padding: 0 6px;
		border: 2px solid #2a1440;
		border-radius: 99px;
		background: #ffc83d;
		font-size: 11px;
		font-style: normal;
		font-weight: 900;
		line-height: 1.5;
	}
	.is-bare {
		--hole: 5px;
		padding: 2px;
	}
	.is-empty {
		background: rgba(255, 253, 248, 0.45);
		filter: none;
	}
	.is-empty::before {
		background: none;
		border: 2px dashed rgba(42, 20, 64, 0.28);
		inset: 0;
	}
	.is-empty img {
		opacity: 0.16;
		filter: grayscale(1);
	}
	.is-empty .name {
		opacity: 0.6;
	}
</style>
