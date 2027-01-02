<script lang="ts">
	// What was in the chest: one of the user's own pictures, and what can be done with it.
	import { toast } from 'svelte-sonner';
	import { setGalleryAlbum, setGalleryFavorite, type AlbumId } from '$lib/apis/image-studio';
	import { user } from '$lib/stores';
	import type { GalleryImage } from '$lib/utils/image-studio-storage';
	import { fallbackToOriginal, imageThumbUrl } from '$lib/utils/image-studio-storage';
	import { copyToClipboard } from '$lib/utils';
	import { ALBUM_LABELS } from './album-data';
	import { artUrl } from './art';
	import { keepBoth, putOut } from './keep-one';
	import { dispatchFromPort } from './port-ops';
	import { add, change } from './save';
	import { play } from './sfx';
	import { portGo } from './ui';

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
	/** One that looks much the same: which of the two is worth keeping? */
	export let rival: GalleryImage | null = null;

	let settled = '';
	let choosing = false;
	async function keep(one: GalleryImage, other: GalleryImage) {
		if (choosing) return;
		choosing = true;
		try {
			if (!(await setGalleryFavorite(localStorage.token, one.id, true))) throw new Error('gone');
			one.favorite = true;
			putOut(other.id);
			change((s) => add(s, 'dark.kept'));
			image = one;
			starred = true;
			settled = '留下的收藏好了，另一张放进了「待清」，回洞里看过再删。';
			rival = null;
			play('gem');
		} catch {
			toast.error('没收藏上，两张都没动，稍后再试');
		} finally {
			choosing = false;
		}
	}
	function both() {
		if (rival) keepBoth([image.id, rival.id]);
		rival = null;
		play('tap');
	}

	let starred = !!image.favorite;
	let album: AlbumId | '' = (image.album as AlbumId | '') ?? '';
	let pickingAlbum = false;
	let savingAlbum = false;
	const albumList = Object.entries(ALBUM_LABELS) as Array<[AlbumId, string]>;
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
	async function moveAlbum(nextAlbum: AlbumId) {
		if (savingAlbum || nextAlbum === album) {
			pickingAlbum = false;
			return;
		}
		savingAlbum = true;
		try {
			const ok = await setGalleryAlbum(localStorage.token, image.id, nextAlbum);
			if (!ok) throw new Error('gone');
			album = nextAlbum;
			image.album = nextAlbum;
			pickingAlbum = false;
			play('snap');
			toast.success(`已归入画册「${ALBUM_LABELS[nextAlbum]}」`);
		} catch {
			play('no');
			toast.error('没归入成功，稍后再试');
		} finally {
			savingAlbum = false;
		}
	}
	async function redraw() {
		if (canReturn) return void use(image);
		if (!image.prompt) return;
		const state = await dispatchFromPort(
			{ to: 'studio', text: image.prompt, ownerId: $user?.id },
			{
				go: $portGo,
				onCopied: () => toast.success('提示词已复制并切回生图工作台，粘贴即可生成')
			}
		);
		if (state === 'failed') toast.error('带去失败，请复制提示词手动粘贴');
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
		{#if rival}
			<p>这两张很像，留哪张？留下的会收藏，另一张先放进「待清」。</p>
			<div class="two" data-halo-reveal-two>
				{#each [[image, rival], [rival, image]] as [one, other] (one.id)}
					<button type="button" disabled={choosing} aria-label={`留下这张：${one.title || one.prompt?.slice(0, 30) || '一张图'}`} on:click={() => keep(one, other)}>
						<img src={imageThumbUrl(one.url)} alt="" on:error={(e) => fallbackToOriginal(e, one.url)} />
						<span>留这张</span>
					</button>
				{/each}
			</div>
			<div class="g-acts"><button type="button" class="g-btn is-small" disabled={choosing} on:click={both}>都留着</button></div>
		{:else}
			{#if settled}<p role="status">{settled}</p>{/if}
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
				<button
					type="button"
					class="g-btn is-small"
					aria-expanded={pickingAlbum}
					data-halo-reveal-album-btn
					on:click={() => { pickingAlbum = !pickingAlbum; play('tap'); }}
				>
					{album ? `画册：${ALBUM_LABELS[album]}` : '归入画册'}
				</button>
				{#if onAlchemy && image.prompt}<button type="button" class="g-btn is-small is-mint" data-halo-reveal-alchemy on:click={() => onAlchemy?.(image)}>拿去炼金拆卡</button>{/if}
				{#if canReturn || image.prompt}<button type="button" class="g-btn is-small is-sky" data-halo-reveal-redraw on:click={() => void redraw()}>{canReturn ? '拿去再画' : '带去工作台再画'}</button>{/if}
			</div>
			{#if pickingAlbum}
				<div class="album-pick" role="group" aria-label="选择画册" data-halo-reveal-albums>
					{#each albumList as [id, name] (id)}
						<button
							type="button"
							aria-pressed={album === id}
							disabled={savingAlbum}
							data-halo-reveal-album={id}
							on:click={() => void moveAlbum(id)}
						>
							{name}
						</button>
					{/each}
				</div>
			{/if}
		{/if}
		<div class="g-acts">
			{#if next}<button type="button" class="g-btn is-gold" on:click={onNext}>{next}</button>{/if}
			<button type="button" class="g-btn" on:click={onClose}>回洞里</button>
		</div>
	</div>
</div>

<style>
	.two {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 10px;
		margin-top: 10px;
	}
	.two button {
		padding: 6px;
		border: 3px solid var(--ink);
		border-radius: 18px;
		background: var(--paper);
		cursor: pointer;
	}
	.two img {
		width: 100%;
		max-height: 38dvh;
		border-radius: 11px;
		object-fit: contain;
	}
	.two span {
		display: block;
		margin-top: 4px;
		font-weight: 800;
	}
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
	.album-pick {
		display: flex;
		flex-wrap: wrap;
		justify-content: center;
		gap: 6px;
		margin-top: 10px;
	}
	.album-pick button {
		min-height: 34px;
		padding: 0 10px;
		border: 2px solid var(--ink);
		border-radius: 999px;
		background: var(--paper);
		color: var(--ink);
		font-size: 12px;
		font-weight: 800;
		cursor: pointer;
	}
	.album-pick button[aria-pressed='true'] {
		background: var(--gold);
	}
	.album-pick button:disabled {
		opacity: 0.55;
	}
</style>
