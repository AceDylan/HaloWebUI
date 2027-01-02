<script lang="ts">
	// The living port: the deck and 数字城区, its people, the ships of real tasks. Looked at in the hall
	// (`fixed`), walked over, built on and played with in 星港建设.
	import { createEventDispatcher, onDestroy, onMount } from 'svelte';
	import { hermesBackgroundRuns } from '$lib/stores';
	import { acts } from './acts';
	import { artUrl, fitCanvas } from './art';
	import { fits, groundOf, type Item, levelOf, spanOf } from './base-data';
	import { aim, type Area, boundsOf, drawBase, type Flight, hitThing, iso, type Lens, placeOf, type Scene, toCell, toScreen } from './base-draw';
	import { lotsNow } from './city-data';
	import { cityRows } from './city-live';
	import { roster, visitorsOf } from './crew-live';
	import { centreOf, Folk, type FolkEvent, type Spot, spotKey, type Walker } from './folk';
	import { blockAt, type LotId, plotOffers } from './ground';
	import { faceArt, heroAt } from './heroes';
	import { crew, pilotOf } from './orbit';
	import { coinsOf, save } from './save';
	import { play } from './sfx';
	import { calm, covered, resting } from './ui';
	import { wornOf } from './wear';
	import { lifeOf, lookOf, petOut, skyOf } from './yard-look';

	export let items: Item[];
	export let fixed = false;
	export let grid = false;
	export let picked: Item | null = null;
	export let lot: LotId | null = null;
	/** whom one looks at, and whether the view goes along */
	export let chosen = -1;
	export let following = false;
	/** what is about to be put down: follows a mouse */
	export let holding = '';
	export let flip = false;
	/** painting a road: a drag lays tiles instead of moving the view */
	export let paint = false;
	export let badges: string[] = [];
	/** land for sale: the price of the next block */
	export let land = 0;
	export let area: Area = 'deck';

	const dispatch = createEventDispatcher<{
		tap: { x: number; y: number; item: Item | null; lot: LotId | null };
		paint: { x: number; y: number };
		/** the picked thing was dragged to another place */
		drop: { x: number; y: number };
		person: number;
		plot: string;
		act: FolkEvent;
	}>();

	let canvas: HTMLCanvasElement;
	let lens: Lens = { w: 1, h: 1, dpr: 1, zoom: 0, cx: 0, cy: 0 };
	let goal: { zoom: number; cx: number; cy: number } | null = null;
	let hover: { x: number; y: number } | null = null;
	/** the picked thing under the finger that drags it, by its middle */
	let pulled: { kind: string; x: number; y: number } | null = null;
	let flights: Flight[] = [];
	let away: number[] = [];
	let talk: { who: number; text: string; left: number; x: number; y: number } | null = null;
	let frame = 0;
	let seen = true;
	const still = calm();

	$: ground = groundOf($save);
	$: look = lookOf($save);
	$: lots = $cityRows ? lotsNow($cityRows, $save) : [];
	$: level = (id: string) => levelOf($save, id);
	$: ghost = holding && hover ? ghostAt(holding, hover.x, hover.y) : pulled ? ghostAt(pulled.kind, pulled.x, pulled.y, !!picked?.flip) : null;
	$: pet = petOut($save) ? (wornOf($save, 'pet')?.art ?? '') : '';
	$: master = Number($save.pref.pilot) || 0;
	$: ships = crew.map((_, who) => wornOf($save, 'ship', who)?.art ?? `ship-${who}`);
	$: offers = land ? { blocks: plotOffers(ground), price: land, can: coinsOf($save) >= land } : null;

	function ghostAt(kind: string, x: number, y: number, turned = flip) {
		const n = spanOf(kind);
		const item: Item = { kind, x: Math.floor(x - (n - 1) / 2), y: Math.floor(y - (n - 1) / 2), ...(turned ? { flip: true } : {}) };
		return { item, ok: item.x >= 0 && item.y >= 0 && fits(picked ? items.filter((i) => i.kind !== picked?.kind || i.x !== picked.x || i.y !== picked.y) : items, item, ground) };
	}

	// ---- the people ----
	export const folk = new Folk((e) => {
		if (e.type === 'use') {
			const act = acts[e.spot.kind];
			if (e.sent) {
				speak(e.who, act.says[Math.floor(Math.random() * act.says.length)]);
				if (act.sound) play(act.sound);
			}
		}
		dispatch('act', e);
	});
	// the crew, and those of the other partners who are about today
	// (as text: the same ones again must not send everybody back to where they came in)
	$: guests = visitorsOf($roster).join();
	$: about = [...crew.keys(), ...(guests ? guests.split(',').map(Number) : [])];
	$: night = skyOf($save) === 'night';
	$: hotLots = new Set(lots.filter((l) => l.week > 0 || l.open > 0).map((l) => `city-${l.lot.id}`));
	$: (folk.set({ items, ground, city: lots.length > 0, night, life: lifeOf($save), hotLots }), gather(about, away, flights));
	$: (folk.own(master, !!pet), about, away);
	function gather(list: number[], out: number[], flying: Flight[]) {
		// one who flies home is here when the ship is down
		const gone = [...out, ...flying.filter((f) => f.home).map((f) => f.who)];
		const dock = folk.spots.find((s) => s.kind === 'dock');
		folk.people(list.filter((who) => !gone.includes(who)), folk.walkers.length ? dock : undefined);
	}

	let before = false;
	const off = hermesBackgroundRuns.subscribe((rows) => {
		const out = [...new Set(rows.map((r) => pilotOf(r.agent)).filter((who) => who >= 0))];
		if (before) {
			for (const who of out) if (!away.includes(who)) flights = [...flights.filter((f) => f.who !== who), { who, t: 0, home: false }];
			for (const who of away) if (!out.includes(who)) flights = [...flights.filter((f) => f.who !== who), { who, t: 1, home: true }];
		}
		before = true;
		away = out;
	});

	export function speak(who: number, text: string) {
		talk = { who, text, left: 4.5, x: -999, y: 0 };
	}
	/** What one says when spoken to: about the work of today first, then about what one is doing. */
	export function chat(who: number) {
		const w = folk.walkers.find((o) => o.who === who);
		if (!w) return;
		const hero = heroAt(who);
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
		const doing = w.use?.on ? acts[w.use.spot.kind].says : [];
		const lines = [...(liveLine ? [liveLine] : []), ...doing, ...hero.lines];
		speak(who, liveLine && talk?.who !== who && !doing.length ? liveLine : lines[Math.floor(Math.random() * lines.length)]);
		folk.cheer(who);
		play('tap', 1 + (who % 6) * 0.12);
	}
	/** Somebody (`who`, else whoever is nearest) goes to use a thing at once. */
	export function send(spot: Spot, who = -1): Walker | null {
		const w = folk.walkers.find((o) => o.who === who);
		return w ? (folk.go(w, spot, true) ? w : null) : folk.call(spot);
	}
	export const spotOf = (thing: Item | LotId) => folk.spots.find((s) => s.key === (typeof thing === 'string' ? `city-${thing}` : spotKey(thing)));

	// ---- the view ----
	function fitOf(what: Area) {
		const a = aim(ground, what, lens.w, lens.h);
		if (fixed) return a;
		// tall and narrow: come closer, the rest is a drag away
		const b = boundsOf(ground, what);
		return { ...a, zoom: Math.max(a.zoom, Math.min(a.zoom * 1.45, (lens.h / (b.y1 - b.y0)) * 0.8)) };
	}
	function moveTo(next: { zoom: number; cx: number; cy: number }) {
		if (still || !lens.zoom) lens = { ...lens, ...next };
		else goal = next;
	}
	export function show(what: Area) {
		area = what;
		moveTo(fitOf(what));
	}
	/** Closer to a thing, with room for the card below. */
	export function visit(spot: Spot) {
		const c = centreOf(spot);
		const p = iso(c.x, c.y);
		moveTo({ zoom: Math.max(1.15, lens.zoom), cx: p.x, cy: p.y - 20 });
	}
	function clampView() {
		const b = boundsOf(ground, 'all');
		lens.cx = Math.max(b.x0, Math.min(b.x1, lens.cx));
		lens.cy = Math.max(b.y0, Math.min(b.y1, lens.cy));
	}
	export function zoomBy(k: number, x = lens.w / 2, y = lens.h / 2) {
		goal = null;
		const least = aim(ground, 'all', lens.w, lens.h).zoom * 0.9;
		const zoom = Math.max(least, Math.min(2.8, lens.zoom * k));
		// the point under the finger stays there
		lens.cx += (x - lens.w / 2) * (1 / lens.zoom - 1 / zoom);
		lens.cy += (y - lens.h / 2) * (1 / lens.zoom - 1 / zoom);
		lens.zoom = zoom;
		clampView();
	}

	// ---- fingers ----
	const fingers = new Map<number, { x: number; y: number }>();
	let start: { x: number; y: number; cx: number; cy: number; moved: boolean; gap: number; zoom: number; grab?: { kind: string; dx: number; dy: number } } | null = null;
	/** One finger on what is picked already takes hold of it: by the spot one touched, a tall thing does
	 * not jump up to its top. */
	function grabAt(p: { x: number; y: number }) {
		if (!picked || holding || fingers.size > 1) return undefined;
		const hit = hitThing(lens, { items, ground, lots, level, look }, p.x, p.y).item;
		if (!hit || hit.kind !== picked.kind || hit.x !== picked.x || hit.y !== picked.y) return undefined;
		const cell = toCell(lens, p.x, p.y);
		const mid = spanOf(hit.kind) / 2;
		return { kind: hit.kind, dx: hit.x + mid - cell.x, dy: hit.y + mid - cell.y };
	}
	const at = (e: PointerEvent | WheelEvent) => {
		const box = canvas.getBoundingClientRect();
		return { x: e.clientX - box.left, y: e.clientY - box.top };
	};
	const gapOf = () => {
		const [a, b] = [...fingers.values()];
		return b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
	};
	function down(e: PointerEvent) {
		if (fixed) return;
		canvas.setPointerCapture?.(e.pointerId);
		const p = at(e);
		fingers.set(e.pointerId, p);
		goal = null;
		start = { x: p.x, y: p.y, cx: lens.cx, cy: lens.cy, moved: fingers.size > 1, gap: gapOf(), zoom: lens.zoom, grab: grabAt(p) };
		pulled = null;
	}
	function move(e: PointerEvent) {
		const p = at(e);
		const cell = toCell(lens, p.x, p.y);
		if (e.pointerType === 'mouse') hover = cell;
		if (!start || !fingers.has(e.pointerId)) return;
		fingers.set(e.pointerId, p);
		if (fingers.size === 2 && start.gap) {
			const [a, b] = [...fingers.values()];
			zoomBy((start.zoom * gapOf()) / start.gap / lens.zoom, (a.x + b.x) / 2, (a.y + b.y) / 2);
			start.moved = true;
			return;
		}
		if (!start.moved && Math.hypot(p.x - start.x, p.y - start.y) < 8) return;
		start.moved = true;
		if (paint) return void dispatch('paint', { x: Math.floor(cell.x), y: Math.floor(cell.y) });
		if (start.grab) return void (pulled = { kind: start.grab.kind, x: cell.x + start.grab.dx, y: cell.y + start.grab.dy });
		following = false;
		lens.cx = start.cx - (p.x - start.x) / lens.zoom;
		lens.cy = start.cy - (p.y - start.y) / lens.zoom;
		clampView();
	}
	function up(e: PointerEvent) {
		fingers.delete(e.pointerId);
		const was = start;
		// one finger of two lifted: the other goes on from where it is
		const to = pulled && ghostAt(pulled.kind, pulled.x, pulled.y).item;
		pulled = null;
		if (to) {
			start = null;
			return void dispatch('drop', { x: to.x, y: to.y });
		}
		const [left] = fingers.values();
		start = left ? { ...left, cx: lens.cx, cy: lens.cy, moved: true, gap: 0, zoom: lens.zoom } : null;
		if (!fixed && (!was || was.moved)) return;
		tapAt(e);
	}
	function tapAt(e: PointerEvent) {
		const p = at(e);
		const cell = toCell(lens, p.x, p.y);
		const [x, y] = [Math.floor(cell.x), Math.floor(cell.y)];
		if (holding) {
			const put = ghostAt(holding, cell.x, cell.y).item;
			return void dispatch('tap', { x: put.x, y: put.y, item: null, lot: null });
		}
		const block = blockAt(x, y);
		if (offers?.blocks.includes(block)) return void dispatch('plot', block);
		// those in front first
		const near = [...folk.walkers]
			.filter((w) => !w.use?.on || !acts[w.use.spot.kind].seats[w.use.seat].at)
			.sort((a, b) => b.x + b.y - a.x - a.y)
			.find((w) => {
				const f = toScreen(lens, w.x + 0.5, w.y + 0.5);
				const k = lens.zoom * look.people;
				return Math.abs(p.x - f.x) < Math.max(14, 15 * k) && p.y > f.y - Math.max(36, 50 * k) && p.y < f.y + 8;
			});
		if (near) {
			chat(near.who);
			if (!fixed) dispatch('person', near.who);
			return;
		}
		if (folk.pet && pet) {
			const f = toScreen(lens, folk.pet.x + 0.5, folk.pet.y + 0.72);
			if (Math.abs(p.x - f.x) < 18 && p.y > f.y - 34 && p.y < f.y + 8) {
				folk.pet.hop = 1;
				folk.cheer(folk.walkers.some((w) => w.who === master) ? master : (folk.walkers[0]?.who ?? -1));
				return void play('meow');
			}
		}
		const hit = hitThing(lens, { items, ground, lots, level, look }, p.x, p.y);
		dispatch('tap', { x, y, item: hit.item ?? null, lot: hit.lot ?? null });
	}

	onMount(() => {
		const ctx = canvas.getContext('2d', { alpha: false });
		const touch = typeof matchMedia === 'function' && matchMedia('(hover: none) and (pointer: coarse)').matches;
		const slow = still ? 400 : fixed || touch ? 32 : 0;
		let last = performance.now();
		let size = 0;
		const loop = (now: number) => {
			frame = requestAnimationFrame(loop);
			if (now - last < slow || !seen || document.hidden || $covered || $resting) return;
			const dt = Math.min(0.1, (now - last) / 1000);
			last = now;
			folk.tick(dt);
			for (const f of flights) f.t += (f.home ? -1 : 1) * dt * 0.32;
			if (flights.some((f) => f.t > 1 || f.t < 0)) flights = flights.filter((f) => f.t >= 0 && f.t <= 1);
			if (!ctx) return;
			const box = fitCanvas(canvas, 2);
			const wide = Math.abs(box.w - lens.w) > 60 || (fixed && box.h !== lens.h);
			lens.w = box.w;
			lens.h = box.h;
			lens.dpr = box.dpr;
			if (!lens.zoom || wide || size !== ground.size) {
				Object.assign(lens, fitOf(area));
				goal = null;
			}
			size = ground.size;
			const friend = following ? folk.walkers.find((w) => w.who === chosen) : undefined;
			if (friend) {
				const p = placeOf(friend);
				goal = { zoom: Math.max(1.25, lens.zoom), cx: p.x, cy: p.y - 24 };
			}
			if (goal) {
				const k = 1 - Math.exp(-dt * (friend ? 3.5 : 7));
				lens.zoom += (goal.zoom - lens.zoom) * k;
				lens.cx += (goal.cx - lens.cx) * k;
				lens.cy += (goal.cy - lens.cy) * k;
				if (!friend && Math.abs(goal.cx - lens.cx) + Math.abs(goal.cy - lens.cy) < 1 && Math.abs(goal.zoom - lens.zoom) < 0.005) goal = null;
			}
			if (talk) {
				const w = folk.walkers.find((o) => o.who === talk?.who);
				const left = talk.left - dt;
				if (!w || left <= 0) talk = null;
				else {
					const p = toScreen(lens, w.x + 0.5, w.y + 0.5);
					talk = { ...talk, left, x: p.x < -20 || p.x > lens.w + 20 || p.y < 0 || p.y > lens.h + 40 ? -999 : p.x, y: p.y - 46 * lens.zoom * look.people };
				}
			}
			const scene: Scene = {
				items: picked && ghost ? items.filter((i) => i.kind !== picked?.kind || i.x !== picked.x || i.y !== picked.y) : items,
				ground, level, folk, pet, flights, hour: skyOf($save), grid: grid || !!holding || !!pulled, offers, picked, lot, chosen, ghost, lots, look, still,
				ship: (who) => ships[who] ?? 'craft-0',
				badge: (id) => badges.includes(id)
			};
			drawBase(ctx, lens, scene, now / 1000);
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
		on:pointercancel={(e) => { fingers.delete(e.pointerId); start = pulled = null; }}
		on:pointerleave={() => (hover = null)}
		on:wheel={(e) => { if (fixed) return; e.preventDefault(); const p = at(e); zoomBy(Math.exp(-e.deltaY * 0.0014), p.x, p.y); }}
	></canvas>
	{#if talk && talk.x > -900}
		<div class="talk" style:left={`${Math.max(108, Math.min(lens.w - 108, talk.x))}px`} style:top={`${Math.max(92, Math.min(lens.h - 20, talk.y - 8))}px`} role="status">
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
