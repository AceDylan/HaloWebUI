<script lang="ts">
	import { onMount } from 'svelte';
	import { setGalleryAlbum, setGalleryFavorite, type AlbumId } from '$lib/apis/image-studio';
	import { formatError } from '$lib/utils/format-error';
	import type { GalleryImage } from '$lib/utils/image-studio-storage';
	import { fallbackToOriginal, imageThumbUrl } from '$lib/utils/image-studio-storage';
	import { ALBUM_LABELS } from './album-data';
	import { artUrl } from './art';
	import Jigsaw from './Jigsaw.svelte';
	import { cuts } from './jigsaw';
	import KeepOneSweep from './KeepOneSweep.svelte';
	import { outIds, putOut, rivalOf, SWEEP_AT } from './keep-one';
	import { allPictures, distinctPrompts, facesFor, type Face } from './pictures';
	import { dispatchFromPort } from './port-ops';
	import Reveal from './Reveal.svelte';
	import { dayKey, hash, seeded, shuffle } from './rand';
	import { num, save, today } from './save';
	import { play } from './sfx';
	import { deal, levelOf, type Tile } from './stack';
	import Stack from './Stack.svelte';
	import PromptMatch from './PromptMatch.svelte';
	import { clockText, portGo } from './ui';
	import { user } from '$lib/stores';

	export let images: GalleryImage[];
	export let use: (image: GalleryImage) => void;
	export let canReturn: boolean;
	export let onAlchemy: ((image: GalleryImage) => void) | null = null;

	type Won = { stars: number; coins: number; candy: number };
	const day = dayKey();

	let all: GalleryImage[] = [];
	let pool: GalleryImage[] = [];
	let sweeping = false;
	$: waiting = (void $save, outIds().length);
	let albumFilter: AlbumId | '' = '';
	let ready = false;
	let busy = false;
	let round: { tiles: Tile[]; faces: Face[]; level: number; daily: boolean; key: number } | null = null;
	let found: { image: GalleryImage; rival: GalleryImage | null; title: string; won: Won | null; daily: boolean } | null = null;
	let wall: GalleryImage[] = [];
	let picked: GalleryImage | null = null;
	let count = 12;
	let puzzle: GalleryImage | null = null;
	let pickedBusy = false;
	let pickedNote = '';
	let pickedError = '';
	let pickingAlbum = false;
	let lastPickedId = '';
	const ALL_ALBUMS = Object.entries(ALBUM_LABELS) as Array<[AlbumId, string]>;
	$: if ((picked?.id ?? '') !== lastPickedId) {
		lastPickedId = picked?.id ?? '';
		pickedNote = '';
		pickedError = '';
		pickingAlbum = false;
	}

	function patchImage(id: string, patch: Partial<GalleryImage>) {
		all = all.map((img) => (img.id === id ? { ...img, ...patch } : img));
		pool = pool.map((img) => (img.id === id ? { ...img, ...patch } : img));
		wall = wall.map((img) => (img.id === id ? { ...img, ...patch } : img));
		if (picked?.id === id) picked = { ...picked, ...patch };
	}

	async function togglePickedFav() {
		if (!picked || pickedBusy) return;
		pickedBusy = true;
		pickedError = '';
		const id = picked.id;
		const next = !picked.favorite;
		try {
			await setGalleryFavorite(localStorage.token, id, next);
			patchImage(id, { favorite: next });
			pickedNote = next ? '已收藏到真图库' : '已取消收藏';
			play('snap');
		} catch (error) {
			pickedError = formatError(error, '收藏状态没改成功');
			play('no');
		} finally {
			pickedBusy = false;
		}
	}

	async function setPickedAlbum(albumId: AlbumId) {
		if (!picked || pickedBusy) return;
		pickedBusy = true;
		pickedError = '';
		const id = picked.id;
		try {
			await setGalleryAlbum(localStorage.token, id, albumId);
			patchImage(id, { album: albumId });
			pickingAlbum = false;
			pickedNote = `已归入「${ALBUM_LABELS[albumId]}」画册`;
			play('snap');
		} catch (error) {
			pickedError = formatError(error, '归册失败，请重试');
			play('no');
		} finally {
			pickedBusy = false;
		}
	}

	function redrawPicked() {
		if (!picked) return;
		play('tap');
		if (canReturn) {
			use(picked);
			return;
		}
		void dispatchFromPort(
			{ to: 'studio', text: picked.prompt || picked.title || '', ownerId: $user?.id },
			{
				go: $portGo,
				onCopied: () => {
					pickedNote = '已复制提示词并切到生图工作台';
				}
			}
		);
	}

	$: level = num($save, 'stack.level') + 1;
	$: dailyDone = today($save, 'stack.daily') > 0;
	$: hard = level % 5 === 0;
	$: albumTabs = (Object.keys(ALBUM_LABELS) as AlbumId[])
		.map((id) => ({ id, name: ALBUM_LABELS[id], count: pool.filter((i) => i.album === id).length }))
		.filter((row) => row.count > 0)
		.sort((a, b) => b.count - a.count);
	$: activePool = albumFilter ? pool.filter((i) => i.album === albumFilter) : pool;

	onMount(async () => {
		all = await allPictures(images);
		pool = distinctPrompts(all);
		ready = true;
		hang();
	});

	function hang(source = activePool) {
		wall = shuffle(source.length ? source : pool).slice(0, 8);
		picked = wall[0] ?? null;
	}

	function pickAlbum(id: AlbumId | '') {
		albumFilter = id;
		play('tap');
		hang(id ? pool.filter((i) => i.album === id) : pool);
	}

	async function begin(daily: boolean, again = false) {
		if (busy) return;
		busy = true;
		play('tap');
		const n = daily ? 12 + Math.min(30, Math.floor(level / 2)) : level;
		const seed = daily ? hash(`stack.${day}`) : hash(`${n}.${again ? Math.random() : num($save, 'stack.level')}`);
		const plan = levelOf(n);
		// Prefer the selected album's pictures, topping up with the rest of the gallery when the album is small.
		const source = activePool.length >= plan.kinds ? activePool : [...activePool, ...pool.filter((i) => !activePool.includes(i))];
		const faces = await facesFor(source, plan.kinds, Math.random);
		found = null;
		round = { tiles: deal(plan, seed), faces, level: n, daily, key: Date.now() };
		busy = false;
	}

	/** Deleted from 待清: no game shows them again. */
	function drop(ids: string[]) {
		const gone = new Set(ids);
		all = all.filter((one) => !gone.has(one.id));
		pool = distinctPrompts(all);
		if (wall.some((one) => gone.has(one.id))) hang();
	}

	/** The chest shows one of the pictures just played with: rather one that has a look-alike, so that
	 * one of the two can go, or else one not starred yet. */
	function reveal(won: Won) {
		if (!round) return;
		const mine = round.faces.flatMap((f) => (f.image ? [f.image] : []));
		const rest = mine.filter((i) => !i.favorite);
		const order = shuffle(rest.length ? rest : mine);
		const image = order.find((one) => rivalOf(one, all)) ?? order[0];
		const { daily } = round;
		if (image) found = { image, rival: rivalOf(image, all), title: daily ? '今日挑战完成' : `第 ${round.level} 关通过`, won, daily };
		round = null;
	}

	const bestOf = (id: number) => $save.lo[`jig.${id}`];
	const starsTotal = () => num($save, 'stack.stars');
	const dailySeed = seeded(hash(`cover.${day}`));
	const mascot = Math.floor(dailySeed() * 3);
</script>

{#if puzzle}
	{#key puzzle.id + count}
		<Jigsaw
			image={puzzle}
			{count}
			onLeave={() => (puzzle = null)}
			onDone={(seconds, coins, best) => {
				if (puzzle) found = { image: puzzle, rival: rivalOf(puzzle, all), title: `${clockText(seconds)} 拼好了${best ? '，新纪录' : ''}`, won: { stars: 0, coins, candy: 0 }, daily: true };
				puzzle = null;
			}}
		/>
	{/key}
{:else if round}
	{#key round.key}
		<Stack
			tiles={round.tiles}
			faces={round.faces}
			level={round.level}
			daily={round.daily}
			onWin={reveal}
			onAgain={() => begin(round?.daily ?? false, true)}
			onLeave={() => (round = null)}
		/>
	{/key}
{:else}
	<div class="cave" style:--bg={`url(${artUrl('cave')})`}>
		<section class="g-card stack">
			<div class="deck" aria-hidden="true">
				{#each wall.slice(0, 5) as one, i (one.id)}
					<img src={imageThumbUrl(one.url)} alt="" style:--i={i} on:error={(e) => fallbackToOriginal(e, one.url)} />
				{/each}
				{#if !wall.length}<img class="plain" src={artUrl('icon-chest')} alt="" />{/if}
			</div>
			<div class="words">
				<h3>叠叠寻宝</h3>
				<p>图块都是你画过的作品。点上面没被压住的，三张一样就收走，下面的格子满了就输。</p>
				<div class="acts">
					<button type="button" class="g-btn is-gold" disabled={!ready || busy} on:click={() => begin(false)}>
						{ready ? `第 ${level} 关${hard ? ' · 难关' : ''}` : '翻图库中…'}
					</button>
					<button type="button" class="g-btn is-coral" disabled={!ready || busy || dailyDone} on:click={() => begin(true)}>
						{dailyDone ? '今日挑战已过' : '今日挑战 +200'}
					</button>
				</div>
				<small>累计 {starsTotal()} 颗星 · 每 5 关一个难关，过了多给一颗星糖</small>
			</div>
		</section>

		<section class="g-card">
			<div class="head">
				<h3>拼一幅自己的画</h3>
				<button type="button" class="g-btn is-small" on:click={() => { hang(); play('tap'); }} disabled={activePool.length < 9}>换一批</button>
			</div>
			{#if albumTabs.length}
				<div class="albums" role="group" aria-label="按画册主题挑图" data-halo-treasure-albums>
					<button type="button" aria-pressed={albumFilter === ''} on:click={() => pickAlbum('')}>全部 {pool.length}</button>
					{#each albumTabs as tab (tab.id)}
						<button type="button" aria-pressed={albumFilter === tab.id} data-halo-treasure-album={tab.id} on:click={() => pickAlbum(tab.id)}>
							{tab.name} {tab.count}
						</button>
					{/each}
				</div>
			{/if}
			{#if wall.length}
				<div class="wall">
					{#each wall as one (one.id)}
						<button type="button" aria-pressed={picked === one} aria-label={one.title || one.prompt?.slice(0, 30) || '一幅作品'} on:click={() => (picked = one)}>
							<img src={imageThumbUrl(one.url)} alt="" on:error={(e) => fallbackToOriginal(e, one.url)} />
						</button>
					{/each}
				</div>
				{#if picked}
					<div class="picked-ops" data-halo-treasure-picked-ops={picked.id}>
						<div class="picked-meta">
							<b>{picked.title || picked.prompt?.slice(0, 40) || '当前选中作品'}</b>
							{#if picked.album && ALBUM_LABELS[picked.album]}
								<span class="g-tag">{ALBUM_LABELS[picked.album]}</span>
							{/if}
						</div>
						<div class="picked-btns">
							<button
								type="button"
								class="g-btn is-small"
								class:is-gold={!!picked.favorite}
								disabled={pickedBusy}
								data-halo-treasure-fav={picked.id}
								on:click={() => void togglePickedFav()}
							>
								{picked.favorite ? '★ 已收藏' : '☆ 收藏'}
							</button>
							<button
								type="button"
								class="g-btn is-small"
								disabled={pickedBusy}
								aria-expanded={pickingAlbum}
								data-halo-treasure-album-btn
								on:click={() => { pickingAlbum = !pickingAlbum; play('tap'); }}
							>
								{picked.album && ALBUM_LABELS[picked.album] ? `画册：${ALBUM_LABELS[picked.album]}` : '归入画册'}
							</button>
							<button
								type="button"
								class="g-btn is-small is-sky"
								data-halo-treasure-redraw={picked.id}
								on:click={redrawPicked}
							>
								带去生图重画 ›
							</button>
							{#if $portGo}
								<button
									type="button"
									class="g-btn is-small"
									data-halo-treasure-gallery
									on:click={() => $portGo?.('/workspace/images?tab=gallery')}
								>
									进图库 ›
								</button>
							{/if}
						</div>
						{#if pickingAlbum}
							<div class="albums picked-albums" role="group" aria-label="选择目标画册">
								{#each ALL_ALBUMS as [aid, aname] (aid)}
									<button
										type="button"
										aria-pressed={picked.album === aid}
										disabled={pickedBusy}
										data-halo-treasure-set-album={aid}
										on:click={() => void setPickedAlbum(aid)}
									>
										{aname}
									</button>
								{/each}
							</div>
						{/if}
						{#if pickedNote}<small class="picked-ok" role="status">{pickedNote}</small>{/if}
						{#if pickedError}<small class="picked-err" role="alert">{pickedError}</small>{/if}
					</div>
				{/if}
				<div class="cuts">
					{#each cuts as c}
						<button type="button" class="g-btn is-small" class:is-sky={count === c.id} aria-pressed={count === c.id} on:click={() => (count = c.id)}>
							{c.name} · {c.coins}{bestOf(c.id) ? ` · 最快 ${clockText(bestOf(c.id))}` : ''}
						</button>
					{/each}
					<button type="button" class="g-btn is-gold go" disabled={!picked} on:click={() => { play('tap'); puzzle = picked; }}>开始拼</button>
				</div>
			{:else}
				<p>{ready ? '图库里还没有作品，先去画一张，就能拿来拼了。' : '翻图库中…'}</p>
			{/if}
		</section>

		<section class="g-card">
			<PromptMatch
				images={activePool.length >= 4 ? activePool : pool}
				owner={$user?.id ?? ''}
				onUse={canReturn ? use : null}
				onOut={(image) => putOut(image.id)}
				{onAlchemy}
			/>
		</section>

		{#if waiting}
			<section class="g-card" data-halo-darkroom-card>
				<div class="head">
					<div>
						<h3>待清 {waiting} 张</h3>
						<small>{waiting >= SWEEP_AT ? '攒得差不多了，一次看完再删。' : '没选上的图先放在这，想清再清。'}</small>
					</div>
					<button type="button" class="g-btn is-small" class:is-gold={waiting >= SWEEP_AT} on:click={() => { play('tap'); sweeping = true; }}>看一遍</button>
				</div>
			</section>
		{/if}
		<img class="mate" src={artUrl(`pilot-${mascot}`)} alt="" />
	</div>
{/if}

{#if sweeping}
	<KeepOneSweep known={all} on:close={() => (sweeping = false)} on:gone={(e) => drop(e.detail)} />
{/if}

{#if found}
	<Reveal
		image={found.image}
		rival={found.rival}
		title={found.title}
		won={found.won}
		{canReturn}
		{use}
		onAlchemy={onAlchemy ? (img) => { found = null; onAlchemy?.(img); } : null}
		next={found.daily ? '' : `下一关（第 ${level} 关）`}
		onNext={() => begin(false)}
		onClose={() => (found = null)}
	/>
{/if}

<style>
	.cave {
		position: relative;
		display: grid;
		flex: 1;
		grid-template-rows: auto auto auto auto 1fr;
		align-items: start;
		gap: 14px;
		padding: 14px 14px 8px;
		overflow: auto;
		background: var(--bg) 50% 100% / cover;
	}
	.stack {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 12px 24px;
	}
	.deck {
		position: relative;
		flex: 1 1 200px;
		height: 150px;
	}
	.deck img {
		position: absolute;
		top: 22px;
		left: calc(50% - 53px + (var(--i) - 2) * 40px);
		width: 106px;
		height: 106px;
		border: 4px solid var(--ink);
		border-radius: 18px;
		background: var(--cream);
		box-shadow: 0 6px 0 var(--ink);
		object-fit: cover;
		transform: translateY(calc((var(--i) - 2) * (var(--i) - 2) * 3px)) rotate(calc((var(--i) - 2) * 7deg));
	}
	.deck .plain {
		border: 0;
		background: none;
		box-shadow: none;
		transform: none;
		left: calc(50% - 53px);
	}
	.words {
		flex: 2 1 260px;
	}
	h3 {
		margin: 0;
		font-size: 19px;
		font-weight: 900;
	}
	p {
		margin: 3px 0 10px;
	}
	.acts {
		display: flex;
		flex-wrap: wrap;
		gap: 10px;
		padding-bottom: 12px;
	}
	.head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		margin-bottom: 10px;
	}
	.albums {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
		margin-bottom: 10px;
	}
	.albums button {
		min-height: 30px;
		padding: 0 10px;
		border: 2px solid var(--ink);
		border-radius: 999px;
		background: #f1e9ff;
		color: var(--ink);
		font-size: 12px;
		font-weight: 800;
		cursor: pointer;
	}
	.albums button[aria-pressed='true'] {
		background: var(--gold);
	}
	.wall {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(74px, 1fr));
		gap: 8px;
	}
	.wall button {
		aspect-ratio: 1;
		padding: 0;
		overflow: hidden;
		border: 3px solid var(--ink);
		border-radius: 14px;
		background: var(--cream);
		cursor: pointer;
	}
	.wall button[aria-pressed='true'] {
		outline: 4px solid var(--gold);
	}
	.wall img {
		width: 100%;
		height: 100%;
		object-fit: cover;
	}
	.picked-ops {
		display: grid;
		gap: 7px;
		margin-top: 10px;
		padding: 9px 10px;
		border: 2px dashed rgba(42, 20, 64, 0.24);
		border-radius: 14px;
		background: rgba(255, 250, 236, 0.75);
	}
	.picked-meta {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
		font-size: 12.5px;
	}
	.picked-meta b {
		flex: 1 1 140px;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.picked-btns {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}
	.picked-albums {
		margin: 0;
	}
	.picked-ok {
		color: #1e6b43;
		font-weight: 750;
	}
	.picked-err {
		color: #b42318;
		font-weight: 750;
	}
	.cuts {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
		margin-top: 12px;
		padding-bottom: 4px;
	}
	.cuts .go {
		margin-left: auto;
	}
	.mate {
		justify-self: end;
		align-self: end;
		height: 136px;
		margin: 4px 14px 0 0;
	}
</style>
