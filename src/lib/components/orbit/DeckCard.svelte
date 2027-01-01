<script lang="ts">
	// One card, as it is held, offered, sold and kept in the book.
	import { artUrl } from './art';
	import { cardOf, costOf, kindNames, rareColors, textOf } from './deck-data';

	export let id: string;
	export let up = false;
	/** what it costs now, when that is not what is printed */
	export let cost: number | null = null;
	export let hit: ((n: number, id: string) => number) | undefined = undefined;
	export let block: ((n: number) => number) | undefined = undefined;
	export let dim = false;

	$: card = cardOf(id);
	$: now = cost ?? costOf(card, up);
	$: text = textOf(card, up, hit, block);
</script>

<span class="card" class:is-dim={dim} data-kind={card.kind} style:--rare={rareColors[card.rare]}>
	{#if card.cost >= 0}<b class="cost" class:is-cheap={now < card.cost}>{now}</b>{/if}
	<b class="name" class:is-up={up}>{card.name}{up ? '+' : ''}</b>
	<span class="art"><img src={artUrl(`dk-${id}`)} alt="" draggable="false" /></span>
	<em>{kindNames[card.kind]}</em>
	<span class="text">{text}</span>
</span>

<style>
	.card {
		position: relative;
		display: flex;
		flex-direction: column;
		align-items: center;
		width: var(--w, 112px);
		height: calc(var(--w, 112px) * 1.46);
		padding: 5px 5px 4px;
		border: 3px solid var(--ink);
		border-radius: 13px;
		background: linear-gradient(180deg, color-mix(in srgb, var(--rare) 62%, #fff) 0%, #fffdf8 46%);
		color: var(--ink);
		text-align: center;
		transition: filter 0.15s;
	}
	.card.is-dim {
		filter: saturate(0.35) brightness(0.86);
	}
	.cost {
		position: absolute;
		top: -9px;
		left: -8px;
		display: grid;
		place-items: center;
		width: 27px;
		height: 27px;
		border: 3px solid var(--ink);
		border-radius: 50%;
		background: #ffd34d;
		font-size: 14px;
		font-weight: 900;
		line-height: 1;
	}
	.cost.is-cheap {
		background: #7be8b4;
	}
	.name {
		width: 100%;
		padding-left: 9px;
		overflow: hidden;
		font-size: calc(var(--w, 112px) * 0.115);
		font-weight: 900;
		line-height: 1.25;
		white-space: nowrap;
	}
	.name.is-up {
		color: #0a7d4c;
	}
	.art {
		display: grid;
		flex: none;
		place-items: center;
		width: 88%;
		height: 38%;
		border: 2px solid var(--ink);
		border-radius: 8px;
		background: #ffe9d6;
		overflow: hidden;
	}
	[data-kind='attack'] .art {
		background: #ffd3cb;
	}
	[data-kind='skill'] .art {
		background: #cfe9ff;
	}
	[data-kind='power'] .art {
		background: #e4d6ff;
	}
	[data-kind='curse'] .art {
		background: #cfc8d8;
	}
	.art img {
		width: auto;
		height: 100%;
		max-height: calc(var(--w, 112px) * 0.53);
		object-fit: contain;
		pointer-events: none;
	}
	em {
		margin-top: -7px;
		padding: 0 7px;
		border: 2px solid var(--ink);
		border-radius: 999px;
		background: var(--rare);
		font-size: 9.5px;
		font-style: normal;
		font-weight: 850;
		line-height: 1.35;
	}
	.text {
		display: grid;
		flex: 1;
		place-items: center;
		min-height: 0;
		overflow: hidden;
		font-size: calc(var(--w, 112px) * 0.096);
		font-weight: 700;
		line-height: 1.28;
		text-wrap: balance;
	}
</style>
