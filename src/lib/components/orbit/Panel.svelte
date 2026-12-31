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
		border: 1px solid rgba(148, 163, 184, 0.2);
		border-radius: 24px;
		background: linear-gradient(165deg, #0f172a 0%, #090e1c 58%, #070b16 100%);
		color: #f1f5f9;
		width: min(780px, 96vw);
		max-width: 96vw;
		max-height: 92dvh;
		overflow: auto;
		overscroll-behavior: contain;
		font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'PingFang SC',
			'Microsoft YaHei', sans-serif;
		font-size: 14px;
		line-height: 1.5;
		box-shadow:
			0 28px 80px -12px rgba(2, 6, 23, 0.82),
			inset 0 1px 0 rgba(255, 255, 255, 0.08);
		color-scheme: dark;
	}
	dialog::backdrop {
		background: rgba(2, 6, 23, 0.72);
		backdrop-filter: blur(6px);
	}
	.orbit-shell {
		min-width: 0;
	}
	header {
		position: sticky;
		top: 0;
		z-index: 4;
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		padding: 13px 16px;
		border-bottom: 1px solid rgba(148, 163, 184, 0.14);
		background: rgba(11, 17, 32, 0.88);
		backdrop-filter: blur(12px);
	}
	.brand {
		display: flex;
		align-items: center;
		gap: 10px;
		min-width: 0;
	}
	.emblem {
		display: grid;
		place-items: center;
		width: 34px;
		height: 34px;
		border-radius: 11px;
		background: linear-gradient(135deg, rgba(56, 189, 248, 0.24), rgba(129, 140, 248, 0.22));
		border: 1px solid rgba(125, 211, 252, 0.28);
		color: #7dd3fc;
	}
	.emblem svg {
		width: 19px;
		height: 19px;
	}
	.brand strong {
		display: block;
		font-size: 16.5px;
		font-weight: 680;
		letter-spacing: -0.01em;
		line-height: 1.25;
		color: #f8fafc;
	}
	.brand small {
		display: block;
		font-size: 10.5px;
		letter-spacing: 0.12em;
		color: #94a3b8;
	}
	.close-btn {
		display: grid;
		place-items: center;
		width: 36px;
		height: 36px;
		padding: 0;
		border: 1px solid rgba(148, 163, 184, 0.18);
		border-radius: 11px;
		background: rgba(30, 41, 59, 0.55);
		color: #cbd5e1;
		cursor: pointer;
		transition: background-color 0.15s ease, color 0.15s ease, border-color 0.15s ease;
	}
	.close-btn:hover {
		background: rgba(51, 65, 85, 0.78);
		border-color: rgba(148, 163, 184, 0.36);
		color: #fff;
	}
	.close-btn svg {
		width: 16px;
		height: 16px;
	}
	.orbit-body {
		padding: 14px 16px 18px;
		min-width: 0;
	}
	dialog :global(small) {
		font-size: 12px;
		color: #94a3b8;
	}
	dialog :global(.orbit-card) {
		padding: 13px 14px;
		border: 1px solid rgba(148, 163, 184, 0.14);
		border-radius: 16px;
		background: rgba(30, 41, 59, 0.42);
		min-width: 0;
	}
	dialog :global(.orbit-pill) {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		padding: 4px 10px;
		border: 1px solid rgba(148, 163, 184, 0.18);
		border-radius: 999px;
		background: rgba(15, 23, 42, 0.72);
		color: #e2e8f0;
		font-size: 11.5px;
		font-variant-numeric: tabular-nums;
	}
	dialog :global(.orbit-pill em) {
		font-style: normal;
		color: #94a3b8;
	}
	dialog :global(.orbit-pill.is-gold) {
		border-color: rgba(251, 191, 36, 0.38);
		background: rgba(120, 53, 15, 0.35);
		color: #fde68a;
	}
	@media (hover: none) and (pointer: coarse) {
		.close-btn {
			width: 40px;
			height: 40px;
		}
	}
</style>
