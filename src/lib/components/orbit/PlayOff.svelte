<script lang="ts">
	// × on a play that comes up by itself: it stays away from now on. Said once, and undone at once.
	import { toast } from 'svelte-sonner';
	import { setOff } from './off';
	import { plays } from './plays';

	export let id: string;
	const name = plays.find((one) => one.id === id)?.name ?? '这个玩法';

	function hide() {
		setOff(id, true);
		toast.info(`以后不再出「${name}」，想它了去星港「我的眼光」打开`, { action: { label: '撤销', onClick: () => setOff(id, false) } });
	}
</script>

<button type="button" class="off" aria-label={`以后别出「${name}」`} title="以后别出这个" data-halo-play-off={id} on:click|stopPropagation={hide}>
	<svg viewBox="0 0 12 12" width="10" height="10" aria-hidden="true"><path d="m2.5 2.500 7 7m0-7-7 7" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" /></svg>
</button>

<style>
	.off {
		display: inline-grid;
		flex: none;
		place-items: center;
		width: 26px;
		height: 26px;
		margin: -3px -4px -3px 0;
		border: 0;
		border-radius: 50%;
		background: none;
		color: inherit;
		opacity: 0.45;
		cursor: pointer;
	}
	@media (hover: none) and (pointer: coarse) {
		.off {
			width: 36px;
			height: 36px;
			margin: -8px -9px -8px -5px;
		}
	}
	.off:hover,
	.off:focus-visible {
		opacity: 0.9;
		background: rgba(120, 120, 140, 0.16);
	}
</style>
