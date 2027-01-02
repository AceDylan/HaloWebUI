<script lang="ts">
	// What was in the chest: one of the user's own pictures, and what can be done with it.
	import { toast } from 'svelte-sonner';
	import { setGalleryFavorite } from '$lib/apis/image-studio';
	import type { GalleryImage } from '$lib/utils/image-studio-storage';
	import { fallbackToOriginal, imageThumbUrl } from '$lib/utils/image-studio-storage';
	import { copyToClipboard } from '$lib/utils';
	import { artUrl } from './art';

	export let image: GalleryImage;
	export let title: string;
	export let won: { stars: number; coins: number; candy: number } | null;
	export let canReturn: boolean;
	export let use: (image: GalleryImage) => void;
	export let onAlchemy: ((image: GalleryImage) => void) | null = null;
	/** '' for no next round */
	export let next: string;
	export let onNext: () => void;
	export let onClose: () => void;

	let starred = !!image.favorite;
	$: date = image.createdAt ? new Date(image.createdAt).toLocaleDateString('zh-CN') : '';

	async function copy() {
		if (await copyToClipboard(image.prompt)) toast.success('提示词已复制');
	}
	async function star() {
		try {
			starred = await setGalleryFavorite(localStorage.token, image.id, !starred);
			image.favorite = starred;
		} catch {
			toast.error('没收藏上，稍后再试');
		}
	}
</script>

<div class="g-veil">
	<div class="g-sheet" role="dialog" aria-label={title}>
		<h3>{title}</h3>
		{#if won}
			<p class="won">
				{#if won.stars}<span class="stars" aria-label={`${won.stars} 颗星`}>{'★'.repeat(won.stars)}<i>{'★'.repeat(3 - won.stars)}</i></span>{/if}
				<span class="g-money"><img src={artUrl('icon-coin')} alt="星币" />+{won.coins}</span>
				{#if won.candy}<span class="g-money"><img src={artUrl('icon-candy')} alt="星糖" />+{won.candy}</span>{/if}
			</p>
		{/if}
		<figure>
			<img src={imageThumbUrl(image.url)} alt={image.title || '你的作品'} on:error={(e) => fallbackToOriginal(e, image.url)} />
			<figcaption>
				<small>{[date, image.model].filter(Boolean).join(' · ')}</small>
				<p>{image.prompt || '没有留下提示词'}</p>
			</figcaption>
		</figure>
		<div class="g-acts">
			<button type="button" class="g-btn is-small" on:click={copy} disabled={!image.prompt}>复制提示词</button>
			<button type="button" class="g-btn is-small" class:is-gold={starred} aria-pressed={starred} on:click={star}>{starred ? '已收藏' : '收藏'}</button>
			{#if onAlchemy && image.prompt}<button type="button" class="g-btn is-small is-mint" data-halo-reveal-alchemy on:click={() => onAlchemy?.(image)}>拿去炼金拆卡</button>{/if}
			{#if canReturn}<button type="button" class="g-btn is-small is-sky" on:click={() => use(image)}>拿去再画</button>{/if}
		</div>
		<div class="g-acts">
			{#if next}<button type="button" class="g-btn is-gold" on:click={onNext}>{next}</button>{/if}
			<button type="button" class="g-btn" on:click={onClose}>回洞里</button>
		</div>
	</div>
</div>

<style>
	.won {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 8px;
	}
	.stars {
		color: #f0a800;
		font-size: 26px;
		line-height: 1;
	}
	.stars i {
		color: #dccfb4;
		font-style: normal;
	}
	figure {
		margin: 10px 0 0;
		padding: 8px;
		border: 3px solid var(--ink);
		border-radius: 18px;
		background: var(--paper);
	}
	figure img {
		width: 100%;
		max-height: 44dvh;
		border-radius: 11px;
		object-fit: contain;
	}
	figcaption {
		text-align: left;
	}
	figcaption p {
		display: -webkit-box;
		margin: 0;
		overflow: hidden;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 3;
		font-size: 13px;
	}
</style>
