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

	function onBackdropClick(e: MouseEvent) {
		if (e.target === box) box.close();
	}
</script>

<!-- svelte-ignore a11y-click-events-have-key-events a11y-no-noninteractive-element-interactions -->
<dialog
	bind:this={box}
	aria-label={tab === '寻宝' ? '图库寻宝' : '星际舰队'}
	on:click={onBackdropClick}
	on:close={() => close('close')}
>
	<div class="orbit-shell">
		<header>
			<div class="brand">
				<span class="emblem" aria-hidden="true">
					<svg viewBox="0 0 24 24">
						<circle cx="12" cy="12" r="4.2" fill="currentColor" />
						<ellipse
							cx="12"
							cy="12"
							rx="10"
							ry="4.2"
							transform="rotate(-24 12 12)"
							fill="none"
							stroke="currentColor"
							stroke-width="1.6"
						/>
					</svg>
				</span>
				<div>
					<strong>{tab === '寻宝' ? '图库寻宝' : '星际舰队'}</strong>
					<small>HALO ORBIT</small>
				</div>
			</div>
			<button
				type="button"
				class="close-btn"
				on:click={() => box.close()}
				aria-label="关闭游戏"
			>
				<svg viewBox="0 0 20 20" aria-hidden="true">
					<path
						d="M5.5 5.5l9 9M14.5 5.5l-9 9"
						stroke="currentColor"
						stroke-width="1.7"
						stroke-linecap="round"
					/>
				</svg>
			</button>
		</header>

		<div class="orbit-body">
			{#if tab === '寻宝'}
				<Treasure {images} {owner} />
			{:else}
				<Fleet {tab} {owner} />
			{/if}
		</div>
	</div>
</dialog>

<style>
	dialog {
		margin: auto;
		padding: 0;
		border: 1px solid rgba(125, 211, 252, 0.22);
		border-radius: 26px;
		background:
			radial-gradient(ellipse 85% 42% at 50% -12%, rgba(56, 189, 248, 0.17), transparent 64%),
			radial-gradient(ellipse 62% 38% at 96% 4%, rgba(129, 140, 248, 0.14), transparent 62%),
			linear-gradient(170deg, #0b1328 0%, #070d1c 54%, #050814 100%);
		color: #f1f5f9;
		width: min(820px, 96vw);
		max-width: 96vw;
		max-height: 92dvh;
		overflow: auto;
		overscroll-behavior: contain;
		font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'PingFang SC',
			'Microsoft YaHei', sans-serif;
		font-size: 14px;
		line-height: 1.5;
		box-shadow:
			0 36px 100px -16px rgba(2, 6, 23, 0.92),
			0 0 0 1px rgba(56, 189, 248, 0.1),
			inset 0 1px 0 rgba(255, 255, 255, 0.14);
		color-scheme: dark;
	}
	dialog::backdrop {
		background: rgba(2, 6, 23, 0.78);
		backdrop-filter: blur(8px);
	}
	.orbit-shell {
		min-width: 0;
	}
	header {
		position: sticky;
		top: 0;
		z-index: 6;
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		padding: 13px 18px;
		border-bottom: 1px solid rgba(148, 163, 184, 0.16);
		background: linear-gradient(180deg, rgba(10, 17, 36, 0.92), rgba(8, 13, 28, 0.86));
		backdrop-filter: blur(14px);
	}
	.brand {
		display: flex;
		align-items: center;
		gap: 11px;
		min-width: 0;
	}
	.emblem {
		display: grid;
		place-items: center;
		width: 36px;
		height: 36px;
		border-radius: 12px;
		background: linear-gradient(135deg, rgba(56, 189, 248, 0.28), rgba(129, 140, 248, 0.26));
		border: 1px solid rgba(125, 211, 252, 0.4);
		color: #bae6fd;
		box-shadow:
			0 0 20px rgba(56, 189, 248, 0.26),
			inset 0 1px 0 rgba(255, 255, 255, 0.22);
	}
	.emblem svg {
		width: 20px;
		height: 20px;
	}
	.brand strong {
		display: block;
		font-size: 16.5px;
		font-weight: 700;
		letter-spacing: -0.01em;
		line-height: 1.25;
		background: linear-gradient(95deg, #ffffff 0%, #dbeafe 65%, #93c5fd 100%);
		-webkit-background-clip: text;
		background-clip: text;
		color: transparent;
	}
	.brand small {
		display: block;
		font-size: 10px;
		letter-spacing: 0.18em;
		color: #7dd3fc;
		opacity: 0.82;
	}
	.close-btn {
		display: grid;
		place-items: center;
		width: 36px;
		height: 36px;
		padding: 0;
		border: 1px solid rgba(148, 163, 184, 0.22);
		border-radius: 12px;
		background: rgba(15, 23, 42, 0.65);
		color: #cbd5e1;
		cursor: pointer;
		transition: background-color 0.15s ease, color 0.15s ease, border-color 0.15s ease;
	}
	.close-btn:hover {
		background: rgba(30, 41, 59, 0.9);
		border-color: rgba(125, 211, 252, 0.45);
		color: #fff;
	}
	.close-btn svg {
		width: 16px;
		height: 16px;
	}
	.orbit-body {
		padding: 15px 18px 20px;
		min-width: 0;
	}
	dialog :global(small) {
		font-size: 12px;
		color: #94a3b8;
	}
	dialog :global(.orbit-card) {
		position: relative;
		padding: 14px 15px;
		border: 1px solid rgba(148, 163, 184, 0.16);
		border-radius: 17px;
		background: linear-gradient(160deg, rgba(22, 33, 58, 0.64), rgba(11, 18, 35, 0.72));
		box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.06);
		min-width: 0;
	}
	dialog :global(.orbit-pill) {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		padding: 4px 11px;
		border: 1px solid rgba(148, 163, 184, 0.22);
		border-radius: 999px;
		background: rgba(8, 14, 30, 0.76);
		backdrop-filter: blur(8px);
		color: #e2e8f0;
		font-size: 11.5px;
		font-variant-numeric: tabular-nums;
	}
	dialog :global(.orbit-pill em) {
		font-style: normal;
		color: #94a3b8;
	}
	dialog :global(.orbit-pill.is-gold) {
		border-color: rgba(251, 191, 36, 0.48);
		background: linear-gradient(135deg, rgba(146, 64, 14, 0.48), rgba(120, 53, 15, 0.34));
		color: #fef08a;
		box-shadow: 0 0 16px rgba(251, 191, 36, 0.18);
	}
	@media (hover: none) and (pointer: coarse) {
		.close-btn {
			width: 40px;
			height: 40px;
		}
	}
</style>
