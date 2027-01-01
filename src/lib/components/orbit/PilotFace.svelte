<script lang="ts">
	// A pilot in the frame picked for them in 装扮间.
	import { artUrl } from './art';
	import { crew } from './orbit';
	import type { Wear } from './wear';

	export let who: number;
	export let frame: Wear | undefined = undefined;
	/** CSS px, frame included */
	export let size = 44;
</script>

<span class="face" style:--size={`${size}px`} style:--hole={frame?.hole ?? 0.86} style:--tint={crew[who]?.tint}>
	<img class="who" class:is-bare={!frame} src={artUrl(`face-${who}`)} alt={crew[who]?.name ?? ''} />
	{#if frame}<img class="frame" src={artUrl(frame.art)} alt="" />{/if}
</span>

<style>
	.face {
		position: relative;
		display: grid;
		flex: none;
		place-items: center;
		width: var(--size);
		height: var(--size);
	}
	.who {
		width: calc(var(--size) * (var(--hole) + 0.06));
		height: calc(var(--size) * (var(--hole) + 0.06));
		border-radius: 50%;
		background: var(--tint);
		object-fit: cover;
	}
	.is-bare {
		border: 2px solid #2a1440;
	}
	.frame {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
	}
</style>
