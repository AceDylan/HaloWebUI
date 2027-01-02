<script lang="ts">
	// 画册 over the gallery: the pictures as cards of a few themes, nine to a page. Picking one shows
	// its pictures below and its page here; what is missing can be drawn from a ready prompt.
	import { onMount } from 'svelte';
	import { slide } from 'svelte/transition';
	import { getGalleryAlbums, sortGalleryAlbums, type AlbumId, type GalleryAlbum } from '$lib/apis/image-studio';
	import { imageThumbUrl, type GalleryImage } from '$lib/utils/image-studio-storage';
	import { ideaFor, PAGE_CARDS, PAGE_COINS, pagesFull, pagesWaiting, takePages } from './album-data';
	import { artUrl } from './art';
	import { change, closeSave, openSave, save } from './save';
	import { buzz, play, setMuted } from './sfx';
	import { calm } from './ui';
	import { frameOfAlbum, ownsWear } from './wear';

	export let owner: string;
	/** the album whose pictures the gallery shows */
	export let picked: AlbumId | '' = '';
	export let onPreview: (id: string) => void;
	export let onDraw: (image: GalleryImage) => void;
	/** Optional direct jumps from an opened album page into 星港 games. */
	export let onAlchemy: ((id: string, album: GalleryAlbum) => void) | null = null;
	export let onTreasure: (() => void) | null = null;
	/** pictures moved to other albums: the gallery reads its page again */
	export let onSorted: () => void = () => {};
	/** changes when the gallery does */
	export let revision = 0;

	const SORT_ROUNDS = 8;
	let albums: GalleryAlbum[] = [];
	let unsorted = 0;
	let gone = false;

	$: album = albums.find((a) => a.id === picked);
	$: waiting = album ? pagesWaiting($save, album.id, album.count) : 0;
	$: waitingAlbums = albums
		.map((a) => ({ a, pages: pagesWaiting($save, a.id, a.count) }))
		.filter((row) => row.pages > 0);
	$: totalWaitingPages = waitingAlbums.reduce((sum, r) => sum + r.pages, 0);
	$: frame = album && frameOfAlbum(album.id);
	$: framed = !!frame && ownsWear($save, frame);
	// a page just filled stays open until it is rewarded
	$: page = album ? pagesFull(album.count) - (waiting && album.count % PAGE_CARDS === 0 ? 1 : 0) : 0;
	$: cards = album ? album.recent.slice(0, album.count - page * PAGE_CARDS).reverse() : [];
	$: blankSlots = album ? [...Array(PAGE_CARDS).keys()].filter((i) => !cards[i]) : [];

	async function read() {
		try {
			const found = await getGalleryAlbums(localStorage.token);
			if (gone) return;
			albums = found.albums;
			unsorted = found.unsorted;
		} catch {
			// The gallery below is complete without it.
		}
	}
	async function sort() {
		let moved = 0;
		for (let i = 0; i < SORT_ROUNDS && unsorted && !gone; i++) {
			const { sorted, left } = await sortGalleryAlbums(localStorage.token).catch(() => ({ sorted: 0, left: 0 }));
			moved += sorted;
			unsorted = left;
			if (!sorted) break;
			await read();
		}
		if (moved && !gone && picked) onSorted();
	}
	onMount(() => {
		void openSave(owner);
		void read().then(sort);
		return () => {
			gone = true;
			closeSave(owner);
		};
	});
	let seen = revision;
	$: if (revision !== seen) {
		seen = revision;
		void read();
	}

	function claim() {
		if (!album) return;
		const { id, count } = album;
		setMuted($save.pref.mute === true);
		change((s) => takePages(s, id, count));
		play('chest');
		buzz(40);
	}
	function claimAllWaiting() {
		if (waitingAlbums.length < 2) return;
		setMuted($save.pref.mute === true);
		change((s) => {
			for (const { a } of waitingAlbums) takePages(s, a.id, a.count);
		});
		play('chest');
		buzz(45);
	}
	function draw(slot: number) {
		if (!album) return;
		const [title, prompt] = ideaFor(album.id, page, slot);
		onDraw({ id: '', url: '', title, prompt, model: '', size: '', createdAt: 0 });
	}
	function drawAnyBlank() {
		if (!blankSlots.length) return;
		const slot = blankSlots[Math.floor(Math.random() * blankSlots.length)];
		draw(slot);
	}
</script>

{#if albums.length}
	<section class="shelf" aria-label="画册" data-halo-albums>
		{#if waitingAlbums.length >= 2}
			<div class="all-bar">
				<button type="button" class="claim-all" data-halo-albums-claim-all on:click={claimAllWaiting}>
					<img src={artUrl('icon-coin')} alt="" />
					一键全领 {waitingAlbums.length} 本画册（+{totalWaitingPages * PAGE_COINS} 星币）
				</button>
			</div>
		{/if}
		<div class="row">
			{#each albums as a (a.id)}
				{@const ring = frameOfAlbum(a.id)}
				{@const ready = pagesWaiting($save, a.id, a.count)}
				<button type="button" class="book" aria-pressed={picked === a.id} data-halo-album={a.id} on:click={() => (picked = picked === a.id ? '' : a.id)}>
					<span class="cover" class:is-plain={!ring || !ownsWear($save, ring)} style:--hole={ring?.hole}>
						{#if a.recent[0]}<img class="pic" src={imageThumbUrl(a.recent[0].url)} alt="" loading="lazy" decoding="async" />{:else}<i class="pic"></i>{/if}
						{#if ring}<img class="rim" src={artUrl(ring.art)} alt="" loading="lazy" />{/if}
						{#if ready}<em>可领</em>{/if}
					</span>
					<b>{a.name}</b>
					<small>{a.count ? `${a.count} 张 · ${a.count % PAGE_CARDS}/${PAGE_CARDS}` : '还空着'}</small>
				</button>
			{/each}
		</div>
		{#if unsorted}<p class="note" role="status">还有 {unsorted} 张在按内容归册…</p>{/if}
		{#if album}
			<div class="page" transition:slide={{ duration: calm() ? 0 : 200 }}>
				<div class="about">
					<b>{album.name} · 第 {page + 1} 页</b>
					<small>
						{#if waiting}集满了 {waiting} 页
						{:else}再来 {PAGE_CARDS - (album.count % PAGE_CARDS)} 张集满这页，得 {PAGE_COINS} 星币{framed ? '' : `和「${frame?.name}」头像框`}{/if}
					</small>
					{#if waiting}
						<button type="button" class="claim" on:click={claim}><img src={artUrl('icon-coin')} alt="" />领 {waiting * PAGE_COINS}{framed ? '' : ' 和头像框'}</button>
					{:else if framed}
						<small class="got">「{frame?.name}」已经在装扮间里了</small>
					{/if}
					{#if (onAlchemy && album.recent[0]) || (onTreasure && album.count >= 3) || blankSlots.length > 0}
						<span class="play-links">
							{#if blankSlots.length > 0}
								<button
									type="button"
									class="play-link"
									data-halo-album-draw-any
									on:click={drawAnyBlank}
								>
									随机画一格
								</button>
							{/if}
							{#if onAlchemy && album.recent[0]}
								<button
									type="button"
									class="play-link"
									data-halo-album-alchemy={album.id}
									on:click={() => album && album.recent[0] && onAlchemy?.(album.recent[0].id, album)}
								>
									拆最新图去炼金
								</button>
							{/if}
							{#if onTreasure && album.count >= 3}
								<button
									type="button"
									class="play-link"
									data-halo-album-treasure={album.id}
									on:click={() => onTreasure?.()}
								>
									去图库寻宝 ›
								</button>
							{/if}
						</span>
					{/if}
				</div>
				<ol>
					{#each [...Array(PAGE_CARDS).keys()] as i}
						{@const card = cards[i]}
						<li>
							{#if card}
								<button type="button" aria-label="看大图" on:click={() => onPreview(card.id)}><img src={imageThumbUrl(card.url)} alt="" loading="lazy" decoding="async" /></button>
							{:else}
								<button type="button" class="blank" title="把这个画题带去工作台" on:click={() => draw(i)}><span>{ideaFor(album.id, page, i)[0]}</span><small>去画</small></button>
							{/if}
						</li>
					{/each}
				</ol>
			</div>
		{/if}
	</section>
{/if}

<style>
	.shelf {
		margin-bottom: 16px;
	}
	.all-bar {
		display: flex;
		justify-content: flex-end;
		margin-bottom: 8px;
	}
	.claim-all {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		min-height: 34px;
		padding: 0 12px 0 7px;
		border-radius: 11px;
		background: #ffc83d;
		box-shadow: inset 0 0 0 2px #2a1440;
		color: #2a1440;
		font-size: 12px;
		font-weight: 800;
		cursor: pointer;
	}
	.claim-all img {
		width: 18px;
		height: 18px;
	}
	.row {
		display: grid;
		grid-template-columns: repeat(8, minmax(0, 1fr));
		gap: 8px;
	}
	.book {
		display: grid;
		justify-items: center;
		align-content: start;
		min-width: 0;
		padding: 8px 3px 7px;
		border-radius: 16px;
		text-align: center;
		transition: background-color 0.15s;
	}
	.book:hover {
		background: var(--surface-hover, rgba(120, 130, 160, 0.1));
	}
	.book[aria-pressed='true'] {
		background: rgba(85, 189, 255, 0.12);
		box-shadow: inset 0 0 0 1.5px var(--halo-ion, #55bdff);
	}
	.cover {
		position: relative;
		width: min(76px, 100%);
		aspect-ratio: 1;
		margin-bottom: 4px;
	}
	.pic {
		position: absolute;
		inset: 0;
		margin: auto;
		width: calc((var(--hole, 0.64) + 0.05) * 100%);
		height: calc((var(--hole, 0.64) + 0.05) * 100%);
		border-radius: 50%;
		background: var(--surface-border);
		object-fit: cover;
	}
	.rim {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
	}
	/* the frame is there to be won */
	.is-plain .rim {
		filter: grayscale(1);
		opacity: 0.4;
	}
	em {
		position: absolute;
		top: 0;
		right: -4px;
		padding: 0 6px;
		border-radius: 999px;
		background: #ffc83d;
		box-shadow: inset 0 0 0 1.5px #2a1440;
		color: #2a1440;
		font-size: 10.5px;
		font-style: normal;
		font-weight: 700;
		line-height: 17px;
	}
	.book b {
		max-width: 100%;
		overflow: hidden;
		font-size: 12.5px;
		font-weight: 600;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	small {
		color: var(--color-gray-500);
		font-size: 11px;
		line-height: 1.4;
	}
	.note {
		margin: 6px 2px 0;
		color: var(--color-gray-500);
		font-size: 12px;
	}
	.page {
		margin-top: 10px;
		padding: 12px;
		border-radius: 18px;
		background: var(--surface-base);
		box-shadow: inset 0 0 0 1px var(--surface-border-strong);
	}
	:global(.dark) .page {
		background: rgba(255, 255, 255, 0.03);
	}
	.about {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 2px 12px;
		margin-bottom: 10px;
	}
	.about b {
		font-size: 13.5px;
		font-weight: 650;
	}
	.about small {
		font-size: 12px;
	}
	.claim {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		min-height: 36px;
		padding: 0 13px 0 6px;
		border-radius: 11px;
		background: #ffc83d;
		box-shadow: inset 0 0 0 2px #2a1440;
		color: #2a1440;
		font-size: 13px;
		font-weight: 700;
	}
	.claim img {
		width: 22px;
	}
	.play-links {
		display: inline-flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
		margin-left: auto;
	}
	.play-link {
		min-height: 30px;
		padding: 0 10px;
		border-radius: 999px;
		box-shadow: inset 0 0 0 1px var(--surface-border-strong);
		font-size: 11.5px;
		font-weight: 650;
		cursor: pointer;
	}
	.play-link:hover {
		background: rgba(85, 189, 255, 0.14);
	}
	ol {
		display: grid;
		grid-template-columns: repeat(9, minmax(0, 1fr));
		gap: 7px;
		margin: 0;
		padding: 0;
		list-style: none;
	}
	/* a phone: one row each, moved sideways, so that the pictures below stay in sight */
	@media (max-width: 599px) {
		.row,
		ol {
			grid-template-columns: none;
			grid-auto-flow: column;
			overflow-x: auto;
			overscroll-behavior-x: contain;
			scrollbar-width: none;
		}
		.row {
			grid-auto-columns: 78px;
			gap: 4px;
			padding: 2px;
		}
		ol {
			grid-auto-columns: 84px;
			margin: 0 -12px;
			padding: 2px 12px;
		}
	}
	li button {
		display: block;
		width: 100%;
		aspect-ratio: 4 / 5;
		overflow: hidden;
		border-radius: 11px;
		background: var(--surface-border);
		box-shadow: 0 0 0 1.5px var(--surface-border-strong);
	}
	li img {
		width: 100%;
		height: 100%;
		object-fit: cover;
	}
	li .blank {
		display: grid;
		place-content: center;
		gap: 3px;
		padding: 4px;
		background: none;
		box-shadow: none;
		outline: 1.5px dashed var(--surface-border-strong);
		outline-offset: -1.5px;
		text-align: center;
	}
	.blank span {
		font-size: 12px;
		font-weight: 550;
		line-height: 1.3;
	}
	.blank small {
		color: var(--color-sky-700, #0369a1);
	}
	:global(.dark) .blank small {
		color: var(--color-sky-300, #7dd3fc);
	}
	.blank:hover {
		background: rgba(85, 189, 255, 0.1);
	}
</style>
