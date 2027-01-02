<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { setGalleryFavorite } from '$lib/apis/image-studio';
	import type { GalleryImage } from '$lib/utils/image-studio-storage';
	import { artUrl } from './art';
	import type { Face } from './pictures';
	import { masterBonus } from './mastery';
	import { add, addToday, atLeast, buy, change, coinsOf, earn, save, today } from './save';
	import { buzz, play } from './sfx';
	import { hintTileOf, isClear, isFree, isFull, mix, putAside, SHELF, stackCoins, starsOf, take, TRAY, trayOf, type Tile } from './stack';
	import { FAV_MATCH_COINS, FAV_MATCH_DAILY, FAV_MATCH_KEY, isFavoriteFace, pickRefillTool, shouldRefillOnChain, type StackTool } from './stack-perks';
	import { holdClose } from './ui';

	export let tiles: Tile[];
	export let faces: Face[];
	export let level: number;
	export let daily: boolean;
	export let onWin: (won: { stars: number; coins: number; candy: number }) => void;
	export let onAgain: () => void;
	export let onLeave: () => void;

	type Tool = StackTool;
	const tools: Record<Tool, { name: string; price: number }> = {
		undo: { name: '撤回', price: 50 },
		mix: { name: '洗牌', price: 80 },
		hand: { name: '挪走三张', price: 100 }
	};
	const rims = ['#ff8f6b', '#5cc7ff', '#ffd23f', '#7be08f', '#c79bff', '#ff9ccf', '#4fd8c4', '#ffb45c', '#8fa2ff', '#c5e35b', '#ff6f8b', '#6fe3ff', '#e8b4ff', '#d9b98a', '#9fb7c9', '#ffef9e'];

	let stage: HTMLDivElement;
	let w = 0;
	let h = 0;
	let free: Record<Tool, number> = { undo: 1, mix: 1, hand: 1 };
	let helps = 0;
	let last: Tile | null = null;
	let chain = 0;
	let chainAt = 0;
	let refills = 0;
	let bonusNote = '';
	let over = false;
	let asking = false;
	let shaken = -1;
	let hintsLeft = 2;
	let hintTileId = -1;
	let lastArt: GalleryImage | null = null;
	let viewingArt = false;
	let favBusy = false;
	let marks = 0;
	let burst: Array<{ id: number; x: number; y: number }> = [];
	const timers = new Set<ReturnType<typeof setTimeout>>();

	$: coins = coinsOf($save);
	// the heap is as large as its own outline allows, whatever shape it has
	const [x0, x1] = [Math.min(...tiles.map((t) => t.x)), Math.max(...tiles.map((t) => t.x)) + 2];
	const [y0, y1] = [Math.min(...tiles.map((t) => t.y)), Math.max(...tiles.map((t) => t.y)) + 2];
	$: roof = shelf.length ? 1.25 : 0;
	$: size = Math.max(24, Math.min(92, (w - 24) / Math.max(TRAY, (x1 - x0) / 2), (h - 34) / ((y1 - y0) / 2 + 1.5 + roof)));
	$: left = (w - (size * (x0 + x1)) / 2) / 2;
	$: trayTop = h - size * 1.24 - 10;
	$: trayLeft = (w - size * TRAY) / 2;
	$: shelfTop = trayTop - size * 1.32;
	$: heapTop = Math.max(14, ((roof ? shelfTop : trayTop) - (size * (y1 - y0)) / 2) / 2) - (y0 * size) / 2;
	$: remaining = tiles.filter((t) => t.at !== 'gone').length;
	$: started = remaining < tiles.length;
	$: open = new Set(tiles.filter((t) => isFree(tiles, t)).map((t) => t.id));
	$: shelf = tiles.filter((t) => t.at === 'shelf');

	// where a tile lies; made anew whenever the stage or the tiles change
	$: spot = placer(tiles, size, left, heapTop, trayTop, trayLeft, shelfTop, w);
	const placer = (all: Tile[], ...[size, left, heapTop, trayTop, trayLeft, shelfTop, w]: number[]) => (t: Tile) => {
		const shelf = all.filter((o) => o.at === 'shelf');
		if (t.at === 'tray' || t.at === 'gone') return { x: trayLeft + t.seat * size, y: trayTop + size * 0.08 };
		if (t.at === 'shelf') return { x: (w - size * SHELF) / 2 + shelf.indexOf(t) * size, y: shelfTop };
		return { x: left + (t.x * size) / 2, y: heapTop + (t.y * size) / 2 - t.z * 3 };
	};
	const later = (ms: number, run: () => void) => {
		const timer = setTimeout(() => {
			timers.delete(timer);
			run();
		}, ms);
		timers.add(timer);
	};

	function tap(t: Tile) {
		if (over || (t.at !== 'shelf' && !open.has(t.id))) {
			if (t.at === 'board') {
				shaken = t.id;
				play('no');
				later(260, () => (shaken = -1));
			}
			return;
		}
		const three = take(tiles, t);
		hintTileId = -1;
		last = three.length ? null : t;
		tiles = tiles;
		if (!three.length) play('tap', 1 + trayOf(tiles).length * 0.05);
		else {
			const faceImg = faces[three[0].kind]?.image;
			if (faceImg) lastArt = faceImg;
			const now = Date.now();
			chain = now - chainAt < 4200 ? chain + 1 : 1;
			chainAt = now;
			play('match', 1 + Math.min(0.8, (chain - 1) * 0.1));
			buzz(chain > 2 ? [20, 20, 40] : 22);
			const mid = spot(three[1]);
			const mark = { id: ++marks, x: mid.x + size / 2, y: mid.y };
			burst = [...burst, mark];
			later(700, () => (burst = burst.filter((b) => b !== mark)));
			const fav = isFavoriteFace(faces[three[0].kind]) && today($save, FAV_MATCH_KEY) < FAV_MATCH_DAILY;
			let refilledName = '';
			if (shouldRefillOnChain(chain, refills)) {
				const pickedTool = pickRefillTool(free);
				free = { ...free, [pickedTool]: free[pickedTool] + 1 };
				refills++;
				refilledName = tools[pickedTool].name;
			}
			if (fav || refilledName) {
				const notes = [
					fav ? `★ 收藏偏爱闪卡 +${FAV_MATCH_COINS} 星币` : '',
					refilledName ? `${chain} 连消充能：免费「${refilledName}」+1` : ''
				].filter(Boolean);
				bonusNote = notes.join(' · ');
				later(2000, () => {
					if (bonusNote === notes.join(' · ')) bonusNote = '';
				});
			}
			change((s) => {
				addToday(s, 'match');
				const extra = (chain > 1 ? Math.min(5, chain - 1) : 0) + (fav ? FAV_MATCH_COINS : 0);
				if (fav) addToday(s, FAV_MATCH_KEY);
				if (extra) earn(s, extra);
			});
		}
		if (isClear(tiles)) win();
		else if (isFull(tiles)) {
			over = true;
			later(380, () => {
				play('lose');
				buzz(120);
			});
		}
	}

	function win() {
		over = true;
		holdClose.set(null);
		const stars = starsOf(helps);
		const first = daily ? !today($save, 'stack.daily') : true;
		const gain = Math.round((daily ? (first ? 200 : 40) : stackCoins(level, stars)) * (1 + masterBonus($save, 'treasure')));
		const candy = !daily && level % 5 === 0 ? 1 : 0;
		change((s) => {
			if (daily) addToday(s, 'stack.daily');
			else atLeast(s, 'stack.level', level);
			add(s, 'stack.stars', stars);
			addToday(s, 'stack');
			earn(s, gain);
			add(s, 'candy.in', candy);
		});
		later(520, () => {
			play('chest');
			buzz([40, 40, 90]);
		});
		later(900, () => onWin({ stars, coins: gain, candy }));
	}

	$: can = {
		undo: !!last && last.at === 'tray',
		mix: tiles.some((t) => t.at === 'board'),
		hand: trayOf(tiles).length > 0 && shelf.length < SHELF
	};

	function help(tool: Tool) {
		if (!can[tool]) return play('no');
		if (free[tool] > 0) free[tool]--;
		else if (!buy(tools[tool].price, () => {})) return play('no');
		helps++;
		hintTileId = -1;
		if (tool === 'undo' && last) {
			last.at = 'board';
			trayOf(tiles).forEach((t, i) => (t.seat = i));
			last = null;
		} else if (tool === 'mix') mix(tiles);
		else {
			putAside(tiles);
			last = null;
		}
		over = false;
		tiles = tiles;
		play('snap');
	}

	function pulseHint() {
		if (over || hintsLeft <= 0) return play('no');
		const pick = hintTileOf(tiles);
		if (!pick) return play('no');
		hintsLeft--;
		hintTileId = pick.id;
		play('gem');
		buzz(14);
		later(2600, () => {
			if (hintTileId === pick.id) hintTileId = -1;
		});
	}

	async function toggleLastArtFav() {
		if (!lastArt || favBusy || typeof setGalleryFavorite !== 'function') return;
		favBusy = true;
		const next = !lastArt.favorite;
		try {
			await setGalleryFavorite(localStorage.token, lastArt.id, next);
			lastArt = { ...lastArt, favorite: next };
			faces = faces.map((f) => (f.image?.id === lastArt?.id ? { ...f, image: { ...f.image, favorite: next } } : f));
			play('snap');
		} catch {
			play('no');
		} finally {
			favBusy = false;
		}
	}

	onMount(() => {
		const measure = () => {
			w = stage.clientWidth;
			h = stage.clientHeight;
		};
		measure();
		const watch = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
		watch?.observe(stage);
		holdClose.set(() => (started && !isClear(tiles) ? (asking = true) : onLeave()));
		return () => watch?.disconnect();
	});
	onDestroy(() => {
		holdClose.set(null);
		timers.forEach(clearTimeout);
	});
</script>

<div class="room" style:--bg={`url(${artUrl('cave')})`}>
	<div class="bar">
		<b>{daily ? '今日挑战' : `第 ${level} 关${level % 5 === 0 ? ' · 难关' : ''}`}</b>
		<span class="g-tag">还有 {remaining} 张</span>
		{#if lastArt}
			<button type="button" class="g-btn is-small art-pill" data-halo-stack-last-art on:click={() => { viewingArt = true; play('tap'); }}>
				{lastArt.favorite ? '★ ' : ''}刚消原画
			</button>
		{/if}
		{#if bonusNote}<span class="g-tag is-perk" data-halo-stack-perk>{bonusNote}</span>{/if}
		{#if chain > 1 && burst.length}<span class="g-tag chain">连消 ×{chain}</span>{/if}
	</div>
	<div class="stage" bind:this={stage} style:--s={`${size}px`}>
		<div class="tray" style:transform={`translate(${trayLeft - 7}px, ${trayTop - 5}px)`} style:width={`${size * TRAY + 14}px`} style:height={`${size * 1.16 + 10}px`}>
			{#each [0, 1, 2, 3, 4, 5, 6] as n (n)}<i></i>{/each}
		</div>
		{#if w}
			{#each tiles as t (t.id)}
				{@const p = spot(t)}
				{@const under = t.at === 'board' && !open.has(t.id)}
				{@const fav = isFavoriteFace(faces[t.kind])}
				<button
					type="button"
					class="tile"
					class:is-under={under}
					class:is-gone={t.at === 'gone'}
					class:is-fav={fav}
					class:is-hint={hintTileId === t.id}
					class:is-shaken={shaken === t.id}
					style:transform={`translate(${p.x}px, ${p.y}px)`}
					style:z-index={t.at === 'board' ? t.z * 20 + t.y : 400 + t.seat}
					style:--rim={fav ? '#ffc83d' : rims[t.kind % rims.length]}
					aria-label={fav ? `${faces[t.kind]?.name}（收藏偏爱闪卡）` : faces[t.kind]?.name}
					data-halo-stack-fav={fav ? '1' : undefined}
					data-halo-stack-hinted={hintTileId === t.id ? '1' : undefined}
					disabled={t.at === 'tray' || t.at === 'gone'}
					on:click={() => tap(t)}
				>
					<span><img src={faces[t.kind]?.src} alt="" draggable="false" />{#if fav}<i class="fav-star" aria-hidden="true">★</i>{/if}</span>
				</button>
			{/each}
		{/if}
		{#each burst as b (b.id)}
			<div class="burst" style:left={`${b.x}px`} style:top={`${b.y}px`} aria-hidden="true">
				{#each [0, 51, 102, 153, 204, 255, 306] as turn}<i style:--a={`${turn}deg`}>★</i>{/each}
			</div>
		{/each}
	</div>
	<div class="help">
		<button type="button" class="g-btn is-small is-sky" data-halo-stack-hint disabled={over || hintsLeft <= 0 || remaining <= 0} on:click={pulseHint}>
			找一组 <small>{hintsLeft}</small>
		</button>
		{#each Object.entries(tools) as [id, tool]}
			{@const kind = id === 'undo' ? 'undo' : id === 'mix' ? 'mix' : 'hand'}
			<button type="button" class="g-btn is-small" disabled={over || !can[kind] || (!free[kind] && coins < tool.price)} on:click={() => help(kind)}>
				<img src={artUrl(`icon-${id}`)} alt="" />{tool.name}
				<small>{free[kind] > 1 ? `免费 ×${free[kind]}` : free[kind] ? '免费' : tool.price}</small>
			</button>
		{/each}
	</div>

	{#if over && !isClear(tiles)}
		<div class="g-veil">
			<div class="g-sheet" role="dialog" aria-label="格子满了">
				<h3>格子满了</h3>
				<p>还剩 {remaining} 张。挪走三张就能接着来。</p>
				<div class="g-acts">
					<button type="button" class="g-btn is-gold" disabled={!can.hand || (!free.hand && coins < tools.hand.price)} on:click={() => help('hand')}>
						<img src={artUrl('icon-hand')} alt="" />挪走三张 {free.hand ? '（免费）' : `（${tools.hand.price} 星币）`}
					</button>
					<button type="button" class="g-btn" on:click={onAgain}>换一副再来</button>
					<button type="button" class="g-btn" on:click={onLeave}>回洞里</button>
				</div>
			</div>
		</div>
	{:else if viewingArt && lastArt}
		<div class="g-veil">
			<div class="g-sheet art-sheet" role="dialog" aria-label="刚消掉的原画" data-halo-stack-art-sheet>
				<h3>{lastArt.title || '刚消掉的真图库原画'}</h3>
				<img class="art-preview" src={lastArt.url} alt={lastArt.title || ''} />
				{#if lastArt.prompt}<p class="art-prompt">{lastArt.prompt.slice(0, 260)}{lastArt.prompt.length > 260 ? '…' : ''}</p>{/if}
				<div class="g-acts">
					<button type="button" class="g-btn is-small" class:is-gold={lastArt.favorite} disabled={favBusy} data-halo-stack-art-fav on:click={() => void toggleLastArtFav()}>
						{lastArt.favorite ? '★ 已收藏（点此取消）' : '☆ 收藏到真图库'}
					</button>
					<button type="button" class="g-btn is-small is-mint" on:click={() => (viewingArt = false)}>继续玩本关</button>
				</div>
			</div>
		</div>
	{:else if asking}
		<div class="g-veil">
			<div class="g-sheet" role="dialog" aria-label="先不玩了？">
				<h3>先不玩了？</h3>
				<p>这一关离开后要重新开始。</p>
				<div class="g-acts">
					<button type="button" class="g-btn is-gold" on:click={() => (asking = false)}>接着玩</button>
					<button type="button" class="g-btn" on:click={onLeave}>离开</button>
				</div>
			</div>
		</div>
	{/if}
</div>

<style>
	.room {
		position: relative;
		display: flex;
		flex: 1;
		flex-direction: column;
		min-height: 0;
		background: linear-gradient(rgba(60, 34, 104, 0.5), rgba(60, 34, 104, 0.72)), var(--bg) center / cover;
	}
	.bar {
		display: flex;
		align-items: center;
		gap: 10px;
		min-height: 42px;
		padding: 6px 14px 0;
	}
	.bar b {
		color: #fff;
		font-size: 17px;
		font-weight: 900;
		text-shadow: 0 2px 0 var(--ink);
	}
	.bar .g-tag {
		background: var(--paper);
	}
	.bar .chain {
		margin-left: auto;
		background: var(--gold);
		font-size: 14px;
	}
	.bar .is-perk {
		background: #fff2b8;
	}
	.stage {
		position: relative;
		flex: 1;
		min-height: 0;
		/* the tiles' own order stays inside: sheets lie above all of them */
		isolation: isolate;
	}
	.tray {
		position: absolute;
		border: 4px solid var(--ink);
		border-radius: 20px;
		background: #8a5fc7;
		display: flex;
		align-items: center;
		padding: 0 3px;
	}
	.tray i {
		flex: 1;
		height: 86%;
		margin: 0 3px;
		border-radius: 14px;
		background: rgba(38, 14, 74, 0.36);
	}
	.tile {
		position: absolute;
		top: 0;
		left: 0;
		width: var(--s);
		height: var(--s);
		padding: calc(var(--s) * 0.025);
		border: 0;
		background: none;
		cursor: pointer;
		transition: transform 0.24s cubic-bezier(0.25, 0.9, 0.35, 1), opacity 0.18s 0.2s;
	}
	.tile span {
		position: relative;
		display: block;
		height: 100%;
		padding: calc(var(--s) * 0.045);
		border: max(2px, calc(var(--s) * 0.045)) solid var(--ink);
		border-radius: calc(var(--s) * 0.2);
		background: var(--rim);
		box-shadow: 0 calc(var(--s) * 0.075) 0 var(--ink);
	}
	.tile.is-fav span {
		border-color: #7c3aed;
	}
	.tile.is-hint span {
		outline: 4px solid #fff275;
		box-shadow: 0 0 0 4px #2a1440, 0 calc(var(--s) * 0.075) 0 var(--ink);
	}
	.art-pill {
		background: #fff2c2;
	}
	.art-sheet {
		display: grid;
		gap: 8px;
		justify-items: center;
	}
	.art-preview {
		max-width: min(260px, 80vw);
		max-height: 36dvh;
		border: 3px solid var(--ink);
		border-radius: 14px;
		object-fit: cover;
	}
	.art-prompt {
		margin: 0;
		font-size: 12.5px;
		line-height: 1.45;
		color: var(--soft);
		text-align: left;
		overflow-wrap: anywhere;
		user-select: text;
	}
	.fav-star {
		position: absolute;
		top: -5px;
		right: -5px;
		display: grid;
		place-items: center;
		width: 18px;
		height: 18px;
		border: 2px solid var(--ink);
		border-radius: 50%;
		background: var(--gold);
		color: var(--ink);
		font-size: 11px;
		font-style: normal;
		font-weight: 900;
		line-height: 1;
	}
	.tile:active span {
		transform: scale(0.94);
	}
	.tile img {
		width: 100%;
		height: 100%;
		border-radius: calc(var(--s) * 0.11);
		background: var(--cream);
		object-fit: cover;
		pointer-events: none;
	}
	.tile.is-under span::after {
		position: absolute;
		inset: calc(var(--s) * 0.025);
		border-radius: calc(var(--s) * 0.2);
		background: rgba(38, 16, 70, 0.56);
		content: '';
	}
	.tile.is-gone {
		opacity: 0;
		pointer-events: none;
	}
	.tile.is-shaken span {
		animation: shake 0.24s;
	}
	@keyframes shake {
		25% {
			transform: translateX(-4px) rotate(-3deg);
		}
		75% {
			transform: translateX(4px) rotate(3deg);
		}
	}
	.burst {
		position: absolute;
		z-index: 600;
		pointer-events: none;
	}
	.burst i {
		position: absolute;
		color: #ffe36b;
		font-size: 22px;
		font-style: normal;
		text-shadow: 0 0 2px var(--ink), 0 2px 0 var(--ink);
		animation: fly 0.6s ease-out both;
	}
	@keyframes fly {
		from {
			transform: translate(-50%, -50%) rotate(var(--a)) translateY(-6px);
		}
		to {
			opacity: 0;
			transform: translate(-50%, -50%) rotate(var(--a)) translateY(-74px) scale(0.5);
		}
	}
	.help {
		display: flex;
		justify-content: center;
		gap: 8px;
		padding: 2px 8px 12px;
	}
	.help .g-btn {
		padding: 3px 10px;
	}
	@media (prefers-reduced-motion: reduce) {
		.tile {
			transition: none;
		}
		.tile.is-shaken span,
		.burst i {
			animation: none;
		}
	}
</style>
