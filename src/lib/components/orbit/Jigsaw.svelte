<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { setGalleryFavorite } from '$lib/apis/image-studio';
	import type { GalleryImage } from '$lib/utils/image-studio-storage';
	import { canvasOf, fitCanvas, INK } from './art';
	import { cutPieces, cuts, outline, table, type Piece } from './jigsaw';
	import { FAV_JIGSAW_BONUS, isEdgePiece, JIGSAW_HINTS_PER_ROUND, pickHintPiece, sortLoosePieces } from './jigsaw-assist';
	import { shuffle } from './rand';
	import { masterBonus } from './mastery';
	import { add, addToday, atMost, change, earn, save } from './save';
	import { buzz, play } from './sfx';
	import { clockText, holdClose, resting } from './ui';

	export let image: GalleryImage;
	export let count: number;
	export let onDone: (seconds: number, coins: number, best: boolean) => void;
	export let onLeave: () => void;

	const cut = cuts.find((c) => c.id === count) ?? cuts[0];
	let canvas: HTMLCanvasElement;
	let img: HTMLImageElement | null = null;
	let failed = false;
	let pieces: Piece[] = [];
	let faces: HTMLCanvasElement[] = [];
	let ghost = true;
	let edgeOnly = false;
	let viewingArt = false;
	let favBusy = false;
	let seconds = 0;
	let left = 0;
	let hintsLeft = JIGSAW_HINTS_PER_ROUND;
	let streak = 0;
	let lastSnapAt = 0;
	let asking = false;
	let finished = false;
	let turned = false;
	let area = { w: 0, h: 0 };
	let spread: ReturnType<typeof table> | null = null;
	let held: { p: Piece; dx: number; dy: number; id: number } | null = null;
	let flash: { p: Piece; at: number } | null = null;
	let dirty = true;

	// a tall picture is cut the other way round
	$: turned = !!img && img.width < img.height;
	const colsOf = () => (turned ? cut.rows : cut.cols);
	const rowsOf = () => (turned ? cut.cols : cut.rows);

	function layout(w: number, h: number) {
		if (!img) return;
		const before = spread;
		const was = area;
		area = { w, h };
		spread = table(w, h, img.width / img.height);
		const { board, loose } = spread;
		const cw = board.w / colsOf();
		const ch = board.h / rowsOf();
		if (!pieces.length) {
			pieces = shuffle(cutPieces(colsOf(), rowsOf(), Date.now() & 0xffff));
			const wide = Math.max(1, Math.ceil(Math.sqrt((pieces.length * loose.w) / Math.max(40, loose.h) / (cw / ch))));
			const tall = Math.ceil(pieces.length / wide);
			pieces.forEach((p, i) => {
				p.x = loose.x + ((i % wide) + 0.5) * (loose.w / wide) + (Math.random() - 0.5) * 10;
				p.y = loose.y + (Math.floor(i / wide) + 0.5) * (loose.h / tall) + (Math.random() - 0.5) * 10;
			});
			left = pieces.length;
		} else if (before) {
			for (const p of pieces) {
				if (p.set) [p.x, p.y] = home(p);
				else {
					p.x = (p.x / was.w) * w;
					p.y = (p.y / was.h) * h;
				}
			}
		}
		const dpr = Math.min(2, window.devicePixelRatio || 1);
		const pad = Math.min(cw, ch) * 0.3;
		const source = img;
		faces = [];
		for (const p of pieces) {
			faces[p.id] = canvasOf((cw + pad * 2) * dpr, (ch + pad * 2) * dpr, (ctx) => {
				ctx.scale(dpr, dpr);
				ctx.translate(pad, pad);
				outline(ctx, p, cw, ch);
				ctx.save();
				ctx.clip();
				ctx.drawImage(source, -p.col * cw, -p.row * ch, board.w, board.h);
				ctx.restore();
				ctx.strokeStyle = 'rgba(255,255,255,.55)';
				ctx.lineWidth = 3;
				ctx.stroke();
				ctx.strokeStyle = INK;
				ctx.lineWidth = 1.6;
				ctx.stroke();
			});
		}
		dirty = true;
	}
	function home(p: Piece): [number, number] {
		if (!spread) return [0, 0];
		const { board } = spread;
		return [board.x + ((p.col + 0.5) * board.w) / colsOf(), board.y + ((p.row + 0.5) * board.h) / rowsOf()];
	}

	function paint(ctx: CanvasRenderingContext2D, dpr: number, now: number) {
		if (!img || !spread) return;
		const { board } = spread;
		ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
		ctx.fillStyle = '#5b4488';
		ctx.fillRect(0, 0, area.w, area.h);
		ctx.fillStyle = INK;
		ctx.beginPath();
		ctx.roundRect(board.x - 7, board.y - 7, board.w + 14, board.h + 14, 12);
		ctx.fill();
		ctx.fillStyle = '#fff1d9';
		ctx.fillRect(board.x, board.y, board.w, board.h);
		if (ghost) {
			ctx.globalAlpha = 0.24;
			ctx.drawImage(img, board.x, board.y, board.w, board.h);
			ctx.globalAlpha = 1;
		}
		const cw = board.w / colsOf();
		const ch = board.h / rowsOf();
		const pad = Math.min(cw, ch) * 0.3;
		const one = (p: Piece, k = 1) => {
			const w = (cw + pad * 2) * k;
			const h = (ch + pad * 2) * k;
			ctx.drawImage(faces[p.id], p.x - w / 2, p.y - h / 2, w, h);
		};
		for (const p of pieces) if (p.set) one(p);
		for (const p of pieces) {
			if (p.set || p === held?.p) continue;
			if (edgeOnly && !isEdgePiece(p)) {
				ctx.globalAlpha = 0.16;
				one(p);
				ctx.globalAlpha = 1;
			} else {
				one(p);
			}
		}
		if (held) {
			ctx.save();
			ctx.shadowColor = 'rgba(20,6,40,.6)';
			ctx.shadowBlur = 14 * dpr;
			ctx.shadowOffsetY = 8 * dpr;
			one(held.p, 1.06);
			ctx.restore();
		}
		if (flash) {
			const t = (now - flash.at) / 420;
			if (t < 1) {
				ctx.globalAlpha = 1 - t;
				ctx.strokeStyle = '#ffe36b';
				ctx.lineWidth = 7;
				ctx.strokeRect(flash.p.x - cw / 2 - t * 9, flash.p.y - ch / 2 - t * 9, cw + t * 18, ch + t * 18);
				ctx.globalAlpha = 1;
				dirty = true;
			} else flash = null;
		}
	}

	function down(e: PointerEvent) {
		if (!spread || held || finished) return;
		const box = canvas.getBoundingClientRect();
		const x = e.clientX - box.left;
		const y = e.clientY - box.top;
		const cw = spread.board.w / colsOf();
		const ch = spread.board.h / rowsOf();
		// small pieces under a thumb: take the nearest of those within reach
		const reachX = Math.max(24, cw * 0.6);
		const reachY = Math.max(24, ch * 0.6);
		let best: Piece | null = null;
		let near = Infinity;
		for (const p of pieces) {
			if (p.set || (edgeOnly && !isEdgePiece(p)) || Math.abs(p.x - x) > reachX || Math.abs(p.y - y) > reachY) continue;
			const d = Math.hypot(p.x - x, p.y - y);
			if (d <= near) {
				near = d;
				best = p;
			}
		}
		if (!best) return;
		const taken = best;
		canvas.setPointerCapture?.(e.pointerId);
		pieces = [...pieces.filter((p) => p !== taken), taken];
		held = { p: taken, dx: taken.x - x, dy: taken.y - y, id: e.pointerId };
		play('tap');
		dirty = true;
	}
	function move(e: PointerEvent) {
		if (!held || held.id !== e.pointerId) return;
		const box = canvas.getBoundingClientRect();
		held.p.x = Math.max(8, Math.min(area.w - 8, e.clientX - box.left + held.dx));
		held.p.y = Math.max(8, Math.min(area.h - 8, e.clientY - box.top + held.dy));
		dirty = true;
	}
	function up(e: PointerEvent) {
		if (!held || held.id !== e.pointerId || !spread) return;
		const p = held.p;
		held = null;
		dirty = true;
		const [hx, hy] = home(p);
		if (Math.hypot(p.x - hx, p.y - hy) > Math.max(16, (spread.board.w / colsOf()) * 0.3)) return;
		p.x = hx;
		p.y = hy;
		p.set = true;
		left = pieces.filter((x) => !x.set).length;
		if (edgeOnly && !pieces.some((x) => !x.set && isEdgePiece(x))) edgeOnly = false;
		const now = performance.now();
		streak = now - lastSnapAt < 5000 ? streak + 1 : 1;
		lastSnapAt = now;
		flash = { p, at: now };
		play('snap', 1 + (pieces.length - left) * 0.012);
		buzz(18);
		if (!left) win();
	}

	function organizeLoose() {
		if (!spread || !img || finished) return;
		const cw = spread.board.w / colsOf();
		const ch = spread.board.h / rowsOf();
		if (sortLoosePieces(pieces, spread.loose, cw, ch) > 0) {
			dirty = true;
			play('tap');
		}
	}

	function useHint() {
		if (!spread || !img || finished || hintsLeft <= 0) return play('no');
		const target = pickHintPiece(pieces);
		if (!target) return;
		const [hx, hy] = home(target);
		target.x = hx;
		target.y = hy;
		target.set = true;
		hintsLeft--;
		left = pieces.filter((x) => !x.set).length;
		if (edgeOnly && !pieces.some((x) => !x.set && isEdgePiece(x))) edgeOnly = false;
		flash = { p: target, at: performance.now() };
		dirty = true;
		play('gem');
		buzz(20);
		if (!left) win();
	}

	function toggleEdgeOnly() {
		if (finished) return;
		if (!edgeOnly && pieces.length > 0 && !pieces.some((p) => !p.set && isEdgePiece(p))) {
			play('no');
			return;
		}
		edgeOnly = !edgeOnly;
		dirty = true;
		play('tap');
	}

	async function toggleImageFavorite() {
		if (favBusy || !image?.id || typeof setGalleryFavorite !== 'function') return;
		favBusy = true;
		const next = !image.favorite;
		try {
			await setGalleryFavorite(localStorage.token, image.id, next);
			image = { ...image, favorite: next };
			play('gem');
			buzz(18);
		} catch {
			play('no');
		} finally {
			favBusy = false;
		}
	}

	function onKey(e: KeyboardEvent) {
		if ($resting || finished) return;
		if ((e.target as HTMLElement | null)?.closest?.('input, textarea, select')) return;
		if (e.key === 'Escape') {
			if (viewingArt) {
				e.preventDefault();
				viewingArt = false;
			} else if (asking) {
				e.preventDefault();
				asking = false;
			}
			return;
		}
		if (asking || viewingArt || e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
		const k = e.key.toLowerCase();
		if (k === 'g') {
			ghost = !ghost;
			dirty = true;
			play('tap');
		} else if (k === 's') {
			organizeLoose();
		} else if (k === 'h') {
			useHint();
		} else if (k === 'e') {
			toggleEdgeOnly();
		}
	}

	function win() {
		finished = true;
		holdClose.set(null);
		const key = `jig.${cut.id}`;
		const favMul = image.favorite ? 1 + FAV_JIGSAW_BONUS : 1;
		const pay = Math.round(cut.coins * (1 + masterBonus($save, 'treasure')) * favMul);
		const best = !$save.lo[key] || seconds < $save.lo[key];
		change((s) => {
			atMost(s, key, seconds);
			add(s, `jig.${cut.id}`);
			addToday(s, 'jigsaw');
			earn(s, pay);
		});
		play('win');
		buzz([40, 40, 90]);
		setTimeout(() => onDone(seconds, pay, best), 900);
	}

	onMount(() => {
		holdClose.set(() => (asking = true));
		const ctx = canvas.getContext('2d', { alpha: false });
		const picture = new Image();
		picture.onload = () => {
			img = picture;
			turned = picture.width < picture.height;
			layout(canvas.clientWidth, canvas.clientHeight);
		};
		picture.onerror = () => (failed = true);
		picture.src = image.url;
		let frame = 0;
		const loop = (now: number) => {
			frame = requestAnimationFrame(loop);
			// put aside, the canvas has no size: what lies on the table stays as it was
			if (!ctx || !img || $resting) return;
			const size = fitCanvas(canvas);
			if (Math.abs(size.w - area.w) > 1 || Math.abs(size.h - area.h) > 1) layout(size.w, size.h);
			if (!dirty) return;
			dirty = false;
			paint(ctx, size.dpr, now);
		};
		frame = requestAnimationFrame(loop);
		const clock = setInterval(() => {
			if (img && !asking && !finished && !document.hidden) seconds++;
		}, 1000);
		return () => {
			cancelAnimationFrame(frame);
			clearInterval(clock);
		};
	});
	onDestroy(() => holdClose.set(null));
</script>

<svelte:window on:keydown={onKey} />

<div class="table">
	<div class="bar">
		<span class="g-tag">{clockText(seconds)}</span>
		<span class="g-tag">还差 {left} 片</span>
		{#if image.favorite}<span class="g-tag is-fav" data-halo-jigsaw-fav>★ 收藏原画 +25%</span>{/if}
		{#if streak >= 3}<span class="g-tag is-hot" data-halo-jigsaw-streak>手感火热 ×{streak}</span>{/if}
		<button type="button" class="g-btn is-small" class:is-gold={edgeOnly} aria-pressed={edgeOnly} data-halo-jigsaw-edge-only disabled={finished} on:click={toggleEdgeOnly}>{edgeOnly ? '只看边角:开' : '只看边角'}</button>
		<button type="button" class="g-btn is-small" data-halo-jigsaw-sort disabled={finished || left <= 1} on:click={organizeLoose}>整理边角</button>
		<button type="button" class="g-btn is-small is-sky" data-halo-jigsaw-hint disabled={finished || hintsLeft <= 0 || left <= 0} on:click={useHint}>提示一片 ({hintsLeft})</button>
		<button type="button" class="g-btn is-small" aria-pressed={ghost} on:click={() => { ghost = !ghost; dirty = true; }}>{ghost ? '收起底图' : '看底图'}</button>
		<button type="button" class="g-btn is-small" data-halo-jigsaw-art on:click={() => { viewingArt = true; play('tap'); }}>原画</button>
		<button type="button" class="g-btn is-small" on:click={() => (asking = true)}>不拼了</button>
	</div>
	<canvas bind:this={canvas} on:pointerdown={down} on:pointermove={move} on:pointerup={up} on:pointercancel={up}></canvas>
	{#if viewingArt}
		<div class="g-veil">
			<div class="g-sheet art-sheet" role="dialog" aria-label="拼图原画" data-halo-jigsaw-art-sheet>
				<h3>原画参考</h3>
				<img class="art-img" src={image.url} alt={image.prompt || '原画'} />
				{#if image.prompt}<p class="art-prompt">{image.prompt}</p>{/if}
				<p><small>快捷键：G 切换底图 · E 只看边角 · S 整理 · H 提示一片</small></p>
				<div class="g-acts">
					<button type="button" class="g-btn is-small" class:is-gold={image.favorite} disabled={favBusy} data-halo-jigsaw-art-fav on:click={() => void toggleImageFavorite()}>
						{favBusy ? '保存中…' : image.favorite ? '★ 已收藏 (+25%)' : '☆ 收藏原画 (+25%)'}
					</button>
					<button type="button" class="g-btn is-small" on:click={() => (viewingArt = false)}>继续拼</button>
				</div>
			</div>
		</div>
	{:else if failed}
		<div class="g-veil"><div class="g-sheet"><h3>这张图没打开</h3><p>原图可能已经不在了，换一张吧。</p><div class="g-acts"><button type="button" class="g-btn is-gold" on:click={onLeave}>换一张</button></div></div></div>
	{:else if asking}
		<div class="g-veil">
			<div class="g-sheet" role="dialog" aria-label="不拼了？">
				<h3>先不拼了？</h3>
				<p>还差 {left} 片，离开后要从头开始。</p>
				<div class="g-acts">
					<button type="button" class="g-btn is-gold" on:click={() => (asking = false)}>接着拼</button>
					<button type="button" class="g-btn" on:click={onLeave}>离开</button>
				</div>
			</div>
		</div>
	{/if}
</div>

<style>
	.table {
		position: relative;
		display: flex;
		flex: 1;
		flex-direction: column;
		min-height: 0;
	}
	.bar {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
		padding: 8px 12px 10px;
	}
	.bar .g-btn:first-of-type {
		margin-left: auto;
	}
	.bar .g-tag {
		padding: 3px 11px;
		background: var(--paper);
		font-size: 13px;
	}
	.bar .is-fav {
		background: #ffe38e;
	}
	.bar .is-hot {
		background: #ffd3c4;
	}
	canvas {
		flex: 1;
		width: 100%;
		min-height: 0;
		touch-action: none;
		cursor: grab;
	}
	.art-sheet {
		max-width: min(440px, 92vw);
	}
	.art-img {
		display: block;
		width: 100%;
		max-height: 46dvh;
		object-fit: contain;
		border: 3px solid var(--ink);
		border-radius: 14px;
		background: #fffdf8;
	}
	.art-prompt {
		max-height: 84px;
		overflow: auto;
		font-size: 13px;
		text-align: left;
		overflow-wrap: anywhere;
	}
</style>
