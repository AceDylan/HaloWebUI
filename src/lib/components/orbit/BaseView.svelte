<script lang="ts">
	// The living port: the deck, its people, the ships of real tasks. Looked at in the hall
	// (`fixed`), walked over and built on in 星港建设.
	import { createEventDispatcher, onDestroy, onMount } from 'svelte';
	import { hermesBackgroundRuns } from '$lib/stores';
	import { artUrl, fitCanvas } from './art';
	import { cellKey, gridOf, levelOf, linkedOf, sizeOf, spanOf, type Item } from './base-data';
	import { drawBase, fitZoom, hitItem, nowHour, toCell, type Flight, type Lens, type Walker } from './base-draw';
	import { roster, visitorsOf } from './crew-live';
	import { faceArt, heroAt } from './heroes';
	import { crew, pilotOf } from './orbit';
	import { save } from './save';
	import { play } from './sfx';
	import { calm } from './ui';

	export let items: Item[];
	export let fixed = false;
	export let grid = false;
	export let picked: Item | null = null;
	/** what is about to be put down: follows a mouse */
	export let holding = '';
	/** painting a road: a drag lays tiles instead of moving the view */
	export let paint = false;
	export let badges: string[] = [];

	const dispatch = createEventDispatcher<{ tap: { x: number; y: number; item: Item | null }; paint: { x: number; y: number } }>();

	let canvas: HTMLCanvasElement;
	let lens: Lens = { w: 1, h: 1, dpr: 1, zoom: 0, panX: 0, panY: 0, size: 8 };
	let hover: { x: number; y: number } | null = null;
	let walkers: Walker[] = [];
	let flights: Flight[] = [];
	let away: number[] = [];
	let talk: { who: number; text: string; left: number; x: number; y: number } | null = null;
	let frame = 0;
	let seen = true;

	$: size = sizeOf($save);
	$: linked = linkedOf(items);
	$: free = gridOf(items);
	$: level = (id: string) => levelOf($save, id);
	$: ghost = holding && hover ? ghostAt(holding, hover.x, hover.y) : null;

	function ghostAt(kind: string, x: number, y: number) {
		const n = spanOf(kind);
		const item = { kind, x: Math.floor(x - (n - 1) / 2), y: Math.floor(y - (n - 1) / 2) };
		const cells = Array.from({ length: n * n }, (_, i) => ({ x: item.x + (i % n), y: item.y + Math.floor(i / n) }));
		return { item, ok: cells.every((c) => c.x >= 0 && c.y >= 0 && c.x < size && c.y < size && (!free.has(cellKey(c.x, c.y)) || free.get(cellKey(c.x, c.y)) === picked)) };
	}

	// ---- the crew: at work it is away, else it strolls, along roads if there are any ----
	const open = (x: number, y: number) => {
		if (x < 0 || y < 0 || x >= size || y >= size) return 0;
		const item = free.get(cellKey(x, y));
		return !item ? 1 : item.kind === 'road' ? 5 : 0;
	};
	// the crew, and those of the other partners who are about today
	// (as text: the same ones again must not send everybody back to where they came in)
	$: guests = visitorsOf($roster).join();
	$: about = [...crew.keys(), ...(guests ? guests.split(',').map(Number) : [])];
	function settleIn() {
		const spots: Array<{ x: number; y: number; w: number }> = [];
		for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (open(x, y)) spots.push({ x, y, w: open(x, y) });
		walkers = about
			.filter((who) => !away.includes(who))
			.flatMap((who) => {
				const old = walkers.find((w) => w.who === who);
				if (old && open(Math.round(old.x), Math.round(old.y))) return [old];
				const roads = spots.filter((s) => s.w > 1);
				const from = roads.length ? roads : spots;
				const at = from[Math.floor(Math.random() * from.length)];
				return at ? [{ who, x: at.x, y: at.y, tx: at.x, ty: at.y, left: false, rest: 1 + (who % 5) * 2, hop: 0 }] : [];
			});
	}
	function stroll(w: Walker, dt: number) {
		w.hop = Math.max(0, w.hop - dt);
		if (w.rest > 0) {
			w.rest -= dt;
			if (w.rest > 0) return;
			const ways = [[1, 0], [-1, 0], [0, 1], [0, -1]]
				.map(([dx, dy]) => ({ x: Math.round(w.x) + dx, y: Math.round(w.y) + dy }))
				.flatMap((c) => Array(open(c.x, c.y)).fill(c));
			const to = ways[Math.floor(Math.random() * ways.length)];
			if (!to) return void (w.rest = 3);
			w.tx = to.x;
			w.ty = to.y;
			w.left = to.x - w.x - (to.y - w.y) < 0;
		}
		const dx = w.tx - w.x;
		const dy = w.ty - w.y;
		const d = Math.hypot(dx, dy);
		const go = 0.75 * dt;
		if (d <= go) {
			w.x = w.tx;
			w.y = w.ty;
			// at night they mostly sit
			w.rest = Math.random() < 0.55 ? 0.01 : (nowHour() === 'night' ? 6 : 2) + Math.random() * 4;
		} else {
			w.x += (dx / d) * go;
			w.y += (dy / d) * go;
		}
	}

	let before: string[] | null = null;
	const off = hermesBackgroundRuns.subscribe((rows) => {
		const now = rows.map((r) => ({ id: r.run_id, who: pilotOf(r.agent) })).filter((r) => r.who >= 0);
		const out = [...new Set(now.map((r) => r.who))];
		if (before) {
			for (const who of out) if (!away.includes(who)) flights = [...flights, { who, t: 0, home: false }];
			for (const who of away) if (!out.includes(who)) flights = [...flights, { who, t: 1, home: true }];
		}
		before = now.map((r) => r.id);
		away = out;
	});
	$: (items, size, away, about, settleIn());

	function say(w: Walker, px: number, py: number) {
		const hero = heroAt(w.who);
		const live = $roster.find((c) => c.hero.id === hero.id);
		const liveLine = live?.out
			? `正跑着 ${live.out} 件后台任务，飞船在航线上呢！`
			: live?.tasks.today
				? `今天刚交完 ${live.tasks.today} 件任务，补给箱记得开！`
				: live?.calls.today.n
					? `今天已经响应 ${live.calls.today.n} 次调用啦，在甲板吹吹风。`
					: live?.said.today
						? `今天聊了 ${live.said.today} 轮，随时待命！`
						: '';
		const lines = liveLine ? [liveLine, ...hero.lines] : hero.lines;
		const pick = liveLine && talk?.who !== w.who ? liveLine : lines[Math.floor(Math.random() * lines.length)];
		talk = { who: w.who, text: pick, left: 4, x: px, y: py };
		w.hop = 0.7;
		play('tap', 1 + w.who * 0.12);
	}

	// ---- fingers ----
	const fingers = new Map<number, { x: number; y: number }>();
	let start: { x: number; y: number; panX: number; panY: number; moved: boolean; gap: number; zoom: number } | null = null;
	const at = (e: PointerEvent | WheelEvent) => {
		const box = canvas.getBoundingClientRect();
		return { x: e.clientX - box.left, y: e.clientY - box.top };
	};
	const gapOf = () => {
		const [a, b] = [...fingers.values()];
		return b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
	};
	function clampView() {
		const half = lens.size * 32 * lens.zoom;
		lens.panX = Math.max(-half, Math.min(half, lens.panX));
		lens.panY = Math.max(-half * 0.7, Math.min(half * 0.7, lens.panY));
	}
	export function zoomBy(k: number, x = lens.w / 2, y = lens.h / 2) {
		const least = fitZoom(lens.w, lens.h, size) * 0.8;
		const zoom = Math.max(least, Math.min(2.6, lens.zoom * k));
		const real = zoom / lens.zoom;
		lens.panX = x - lens.w / 2 - (x - lens.w / 2 - lens.panX) * real;
		lens.panY = y - lens.h / 2 - (y - lens.h / 2 - lens.panY) * real;
		lens.zoom = zoom;
		clampView();
	}
	function down(e: PointerEvent) {
		if (fixed) return;
		canvas.setPointerCapture?.(e.pointerId);
		const p = at(e);
		fingers.set(e.pointerId, p);
		start = { x: p.x, y: p.y, panX: lens.panX, panY: lens.panY, moved: false, gap: gapOf(), zoom: lens.zoom };
	}
	function move(e: PointerEvent) {
		const p = at(e);
		const cell = toCell(lens, p.x, p.y);
		if (e.pointerType === 'mouse') hover = cell;
		if (!start || !fingers.has(e.pointerId)) return;
		fingers.set(e.pointerId, p);
		if (fingers.size === 2 && start.gap) {
			zoomBy((start.zoom * gapOf()) / start.gap / lens.zoom);
			start.moved = true;
			return;
		}
		if (!start.moved && Math.hypot(p.x - start.x, p.y - start.y) < 8) return;
		start.moved = true;
		if (paint) return void dispatch('paint', { x: Math.floor(cell.x), y: Math.floor(cell.y) });
		lens.panX = start.panX + p.x - start.x;
		lens.panY = start.panY + p.y - start.y;
		clampView();
	}
	function up(e: PointerEvent) {
		fingers.delete(e.pointerId);
		const was = start;
		if (!fingers.size) start = null;
		if (!fixed && (!was || was.moved)) return;
		tapAt(e);
	}
	function tapAt(e: PointerEvent) {
		const p = at(e);
		const cell = toCell(lens, p.x, p.y);
		if (!holding) {
			const near = walkers.find((w) => Math.hypot(w.x + 0.5 - cell.x, w.y + 0.5 - cell.y) < 0.8 || Math.hypot(w.x - 0.1 - cell.x, w.y - 0.1 - cell.y) < 0.6);
			if (near) return say(near, p.x, p.y);
		}
		const item = holding ? null : hitItem(lens, items, p.x, p.y, level);
		const put = holding ? ghostAt(holding, cell.x, cell.y).item : null;
		dispatch('tap', { x: put?.x ?? Math.floor(cell.x), y: put?.y ?? Math.floor(cell.y), item });
	}

	onMount(() => {
		const ctx = canvas.getContext('2d', { alpha: false });
		const slow = calm() ? 400 : fixed ? 32 : 0;
		let last = performance.now();
		const loop = (now: number) => {
			frame = requestAnimationFrame(loop);
			if (now - last < slow || !seen || document.hidden) return;
			const dt = Math.min(0.1, (now - last) / 1000);
			last = now;
			for (const w of walkers) stroll(w, dt);
			for (const f of flights) f.t += (f.home ? -1 : 1) * dt * 0.32;
			if (flights.some((f) => f.t > 1 || f.t < 0)) flights = flights.filter((f) => f.t >= 0 && f.t <= 1);
			if (talk) {
				talk.left -= dt;
				if (talk.left <= 0) talk = null;
			}
			if (!ctx) return;
			const box = fitCanvas(canvas, 2);
			// tall and narrow: come closer, the rest is a drag away
			const all = fitZoom(box.w, box.h, size);
			const fit = fixed ? all : Math.max(all, Math.min(all * 1.45, (box.h / (size * 32 + 130)) * 0.8));
			const fresh = !lens.zoom || lens.size !== size || (fixed && lens.zoom !== fit) || Math.abs(box.w - lens.w) > 60;
			lens = { ...lens, ...box, size, ...(fresh ? { zoom: fit, panX: 0, panY: fixed ? 18 * fit : 24 * fit } : {}) };
			drawBase(ctx, lens, { items, level, linked, walkers, flights, away, hour: nowHour(), grid: grid || !!holding, picked, ghost, badge: (id) => badges.includes(id) }, now / 1000);
		};
		frame = requestAnimationFrame(loop);
		const watch = typeof IntersectionObserver === 'function' ? new IntersectionObserver((rows) => (seen = rows.at(-1)?.isIntersecting ?? true)) : null;
		watch?.observe(canvas);
		return () => watch?.disconnect();
	});
	onDestroy(() => {
		cancelAnimationFrame(frame);
		off();
	});
</script>

<div class="view" class:is-fixed={fixed}>
	<canvas
		bind:this={canvas}
		aria-label="我的星港"
		on:pointerdown={down}
		on:pointermove={move}
		on:pointerup={up}
		on:pointercancel={(e) => { fingers.delete(e.pointerId); start = null; }}
		on:pointerleave={() => (hover = null)}
		on:wheel={(e) => { if (fixed) return; e.preventDefault(); const p = at(e); zoomBy(Math.exp(-e.deltaY * 0.0014), p.x, p.y); }}
	></canvas>
	{#if talk}
		<div class="talk" style:left={`${Math.max(100, Math.min(lens.w - 100, talk.x))}px`} style:top={`${Math.max(84, talk.y - 46)}px`} role="status">
			<img src={artUrl(faceArt(talk.who))} alt="" /><span><b>{heroAt(talk.who).name}</b>{talk.text}</span>
		</div>
	{/if}
</div>

<style>
	.view {
		position: absolute;
		inset: 0;
		overflow: hidden;
	}
	canvas {
		display: block;
		width: 100%;
		height: 100%;
		touch-action: none;
	}
	.is-fixed canvas {
		touch-action: pan-y;
		cursor: pointer;
	}
	.talk {
		position: absolute;
		display: flex;
		align-items: center;
		gap: 7px;
		width: max-content;
		max-width: 210px;
		padding: 5px 11px 5px 5px;
		border: 3px solid var(--ink);
		border-radius: 16px;
		background: var(--paper);
		font-size: 12.5px;
		font-weight: 650;
		line-height: 1.35;
		transform: translate(-50%, -100%);
		pointer-events: none;
	}
	.talk img {
		width: 34px;
		height: 34px;
		border: 2px solid var(--ink);
		border-radius: 50%;
		object-fit: cover;
	}
	.talk b {
		display: block;
		font-size: 11.5px;
	}
</style>
