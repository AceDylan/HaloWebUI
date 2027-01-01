<script lang="ts">
	// What waits all over the port, in one card at the top of the hall: what there is and where it
	// lies, and one press for all of it. Who would rather open things one by one goes to their rooms.
	import { artUrl } from './art';
	import type { Place } from './ui';
	import { waitCount, type Wait } from './waits';

	export let list: Wait[];
	export let go: (place: Place) => void;
	export let take: () => void;

	$: count = waitCount(list);
</script>

<section class="g-card waits" aria-label="待领的奖励" data-halo-waits>
	<div class="head">
		<h3>有 {count} 样待领</h3>
		<button type="button" class="g-btn is-gold" on:click={take} data-halo-waits-all>全部收下</button>
	</div>
	<ul>
		{#each list as one (one.id)}
			{@const text = one.steady ? `${one.count.toLocaleString('en-US')} ${one.unit}` : `${one.count} ${one.unit}`}
			<li>
				{#if one.place}
					<button type="button" aria-label={`${one.name}，${text}，去看看`} on:click={() => one.place && go(one.place)}>
						<img src={artUrl(one.icon)} alt="" /><b>{one.name}</b><span>{text}</span>
					</button>
				{:else}
					<span class="one"><img src={artUrl(one.icon)} alt="" /><b>{one.name}</b><span>{text}</span></span>
				{/if}
			</li>
		{/each}
	</ul>
</section>

<style>
	.waits {
		background: #fff3c4;
	}
	.head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
	}
	h3 {
		margin: 0;
		font-size: 17px;
		font-weight: 900;
	}
	ul {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
		margin: 11px 0 2px;
		padding: 0;
		list-style: none;
	}
	li button,
	.one {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		min-height: 40px;
		padding: 2px 12px 2px 7px;
		border: 2px solid var(--ink);
		border-radius: 999px;
		background: var(--paper);
		color: var(--ink);
		font-size: 13px;
		white-space: nowrap;
	}
	li button {
		cursor: pointer;
	}
	.one {
		border-style: dashed;
	}
	img {
		width: 26px;
		height: 26px;
		object-fit: contain;
	}
	b {
		font-weight: 800;
	}
</style>
