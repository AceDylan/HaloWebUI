<script lang="ts">
	import { onMount, createEventDispatcher } from 'svelte';
	import { user } from '$lib/stores';
	import type { GalleryImage } from '$lib/utils/image-studio-storage';
	import Fleet from './Fleet.svelte';
	import Treasure from './Treasure.svelte';
	export let images: GalleryImage[] = [];
	export let tab: string;
	let box: HTMLDialogElement;
	const close = createEventDispatcher();
	const owner = $user?.id;
	$: if (box && owner !== $user?.id) box.close();
	onMount(() => {
		box.showModal();
		return () => box?.close();
	});
</script>

<dialog
	bind:this={box}
	aria-label={tab === '寻宝' ? '图库寻宝' : '星际舰队'}
	on:close={() => close('close')}
>
	<header>
		<strong>{tab === '寻宝' ? '图库寻宝' : '星际舰队'}</strong><small>HALO　/　ORBIT</small><button
			on:click={() => box.close()}
			aria-label="关闭游戏">✕</button
		>
	</header>
	{#if tab === '寻宝'}<Treasure {images} {owner} />{:else}<Fleet {tab} {owner} />{/if}
</dialog>

<style>
	dialog {
		margin: auto;
		padding: 0 16px 16px;
		border: 1px solid #465777;
		border-radius: 24px;
		background: radial-gradient(ellipse at top left, #20385c, #0a1227 65%);
		color: #f1f7ff;
		width: min(720px, 96vw);
		max-width: 96vw;
		max-height: 92dvh;
		overflow: auto;
		overscroll-behavior: contain;
		font: 14px/1.55 system-ui;
		box-shadow: 0 30px 90px #03091bbe;
		color-scheme: dark;
	}
	dialog::backdrop {
		background: #020519a8;
	}
	header {
		display: flex;
		gap: 12px;
		align-items: center;
		position: sticky;
		top: 0;
		background: #101d35;
		z-index: 3;
		padding: 12px 16px;
		margin: 0 -16px 14px;
	}
	header strong {
		font-size: 19px;
	}
	header button {
		margin-left: auto;
	}
	dialog :global(button) {
		border: 1px solid #8fb4ed42;
		border-radius: 13px;
		background: #92bfff12;
		color: inherit;
		padding: 8px 12px;
		min-height: 40px;
		touch-action: manipulation;
		overflow-wrap: anywhere;
	}
	dialog :global(button:disabled) {
		opacity: 0.65;
	}
	dialog :global(button:active),
	dialog :global(button[aria-pressed='true']) {
		background: #9de9e4;
		color: #092035;
	}
	dialog :global(small) {
		font-size: 12px;
		color: #afc5e0;
	}
	dialog :global(.orbit-row) {
		display: flex;
		gap: 7px;
		flex-wrap: wrap;
		align-items: center;
		margin: 10px 0;
	}
	dialog :global(.orbit-grid) {
		display: grid;
		gap: 10px;
		grid-template-columns: minmax(0, 1fr);
	}
	dialog :global(.orbit-card) {
		padding: 14px;
		border: 1px solid #cae2ff23;
		border-radius: 17px;
		background: #c6deff09;
		min-width: 0;
	}
	dialog :global(progress) {
		width: 100%;
		height: 8px;
		accent-color: #61edcf;
	}
	@media (min-width: 600px) {
		dialog :global(.orbit-grid) {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
	}
</style>
