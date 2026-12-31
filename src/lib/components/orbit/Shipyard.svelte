<script lang="ts">
	// 星际造船厂: put a ship together, see what does not work and why, fly it against the ladder.
	import { onDestroy, onMount } from 'svelte';
	import { artUrl, fitCanvas } from './art';
	import { alloyOf, type Fleet } from './orbit';
	import { hash, seeded } from './rand';
	import { add, addToday, atLeast, buy, change, coinsOf, earn, num, prefer, save, write } from './save';
	import { buzz, play } from './sfx';
	import {
		assemble,
		cellsOf,
		craftOf,
		fits,
		hullCost,
		hullOf,
		hulls,
		inspect,
		partOf,
		parts,
		priceOf,
		rivalOf,
		SHIPS_KEPT,
		shipOf,
		slotOf,
		stockOf,
		TECH_MAX,
		techCost,
		troubleText,
		winCoins,
		writeShip,
		type PartId,
		type Piece
	} from './ship-data';
	import { drawDuel, drawYard } from './ship-draw';
	import { duel, partLeft, step, vessel, type Duel } from './ship-engine';
	import { holdClose, taskNews } from './ui';

	export let fleet: Fleet;

	type Tab = 'build' | 'shop' | 'fight';
	let tab: Tab = 'build';
	let canvas: HTMLCanvasElement;
	let arena: HTMLCanvasElement;
	let holding: PartId | '' = '';
	let turn = 0;
	let picked: Piece | null = null;
	let ghost: { piece: Piece; ok: boolean } | null = null;
	let drag: { piece: Piece; dx: number; dy: number; moved: boolean; sx: number; sy: number } | null = null;
	let note = '';
	let noteTimer: ReturnType<typeof setTimeout>;
	let frame = 0;
	let fight: Duel | null = null;
	let fightStage = 0;
	let fast = false;
	let paused = false;
	let result: { won: boolean; coins: number; gift: PartId | ''; dealt: number } | null = null;

	$: n = hullOf($save);
	$: slot = slotOf($save);
	$: pieces = shipOf($save, slot);
	$: tech = (id: PartId) => num($save, `pt.${id}`);
	$: report = inspect(pieces, tech);
	$: alloy = alloyOf(fleet, $save);
	$: coins = coinsOf($save);
	$: stage = num($save, 'duel.stage') + 1;
	$: rival = rivalOf(stage, seeded(hash(`rival.${stage}`)));
	$: rivalRating = Math.round(inspect(rival.pieces).rating * rival.mul);
	$: chosen = picked ? pieces.find((p) => p.id === picked?.id && p.x === picked.x && p.y === picked.y) ?? null : null;
	$: left = (id: PartId) => stockOf($save, id) - pieces.filter((p) => p.id === id).length;
	$: craft = craftOf(report.rating);
	$: useOwn = $save.pref.ownship === true;
	$: nextHull = num($save, 'hull') + 1;

	const tell = (text: string) => {
		note = text;
		clearTimeout(noteTimer);
		noteTimer = setTimeout(() => (note = ''), 2400);
	};
	const lay = (next: Piece[]) => change((s) => write(s, `ship.${slot}`, writeShip(next) || '-'));

	const cellPx = (w: number, h: number) => Math.min(w / (n + 0.4), h / (n + 0.9));
	function cellAt(e: PointerEvent) {
		const box = canvas.getBoundingClientRect();
		const c = cellPx(box.width, box.height);
		return { x: (e.clientX - box.left - (box.width - c * n) / 2) / c, y: (e.clientY - box.top - (box.height - c * (n + 0.5)) / 2) / c };
	}
	const pieceAt = (x: number, y: number) => pieces.find((p) => cellsOf(p).some((c) => c.x === Math.floor(x) && c.y === Math.floor(y))) ?? null;
	function put(id: PartId, x: number, y: number) {
		const piece = { id, x: Math.floor(x), y: Math.floor(y), r: partOf(id)!.turns ? turn : 0 };
		// nudged inside when a big part is dropped near the rim
		const wide = Math.max(...cellsOf(piece).map((c) => c.x)) - piece.x;
		const tall = Math.max(...cellsOf(piece).map((c) => c.y)) - piece.y;
		piece.x = Math.max(0, Math.min(n - 1 - wide, piece.x));
		piece.y = Math.max(0, Math.min(n - 1 - tall, piece.y));
		return piece;
	}
	function down(e: PointerEvent) {
		canvas.setPointerCapture?.(e.pointerId);
		const p = cellAt(e);
		const on = pieceAt(p.x, p.y);
		if (holding) {
			const piece = put(holding, p.x, p.y);
			ghost = { piece, ok: fits(pieces, piece, n) };
		} else if (on) drag = { piece: on, dx: p.x - on.x, dy: p.y - on.y, moved: false, sx: p.x, sy: p.y };
	}
	function move(e: PointerEvent) {
		const p = cellAt(e);
		if (holding && (e.pointerType === 'mouse' || ghost)) {
			const piece = put(holding, p.x, p.y);
			ghost = { piece, ok: fits(pieces, piece, n) };
		}
		if (!drag) return;
		if (!drag.moved && Math.hypot(p.x - drag.sx, p.y - drag.sy) < 0.3) return;
		drag.moved = true;
		const piece = { ...drag.piece, x: Math.round(p.x - drag.dx), y: Math.round(p.y - drag.dy) };
		ghost = { piece, ok: fits(pieces.filter((o) => o !== drag?.piece), piece, n) };
	}
	function up(e: PointerEvent) {
		const p = cellAt(e);
		const was = drag;
		const at = ghost;
		drag = null;
		ghost = null;
		if (was?.moved && at) {
			const rest = pieces.filter((o) => o !== was.piece);
			const outside = p.x < -0.4 || p.y < -0.6 || p.x > n + 0.4 || p.y > n + 0.9;
			if (outside && was.piece.id !== 'cockpit') {
				lay(rest);
				picked = null;
				play('tap', 0.8);
			} else if (at.ok) {
				lay([...rest, at.piece]);
				picked = at.piece;
				play('snap');
			} else play('no');
			return;
		}
		if (was) {
			picked = chosen === was.piece ? null : was.piece;
			play('tap');
			return;
		}
		if (!holding || !at) {
			picked = null;
			return;
		}
		if (!at.ok) {
			const on = pieceAt(p.x, p.y);
			if (on) {
				holding = '';
				picked = on;
				return;
			}
			return play('no');
		}
		lay([...pieces, at.piece]);
		play('snap');
		buzz(12);
		if (left(holding) <= 1) holding = '';
	}
	function hold(id: PartId) {
		if (left(id) <= 0) {
			tell(id === 'cockpit' ? '一艘船只有一个驾驶舱' : `${partOf(id)?.name}用完了，去零件铺买`);
			return play('no');
		}
		holding = holding === id ? '' : id;
		picked = null;
		turn = 0;
		play('tap');
	}
	function rotate() {
		if (holding) turn = (turn + 1) % 4;
		else if (chosen) {
			for (let r = 1; r < 4; r++) {
				const to = { ...chosen, r: (chosen.r + r) % 4 };
				const rest = pieces.filter((o) => o !== chosen);
				if (!fits(rest, to, n)) continue;
				lay([...rest, to]);
				picked = to;
				return play('snap');
			}
			play('no');
		}
	}
	function drop() {
		if (!chosen || chosen.id === 'cockpit') return play('no');
		lay(pieces.filter((o) => o !== chosen));
		picked = null;
		play('tap', 0.8);
	}
	function auto() {
		const wish = parts.flatMap((p) => Array(Math.min(8, stockOf($save, p.id))).fill(p.id)) as PartId[];
		const order: PartId[] = ['core', 'laser', 'engine', 'shield', 'missile', 'drone', 'core', 'gatling', 'cell', 'engine', 'laser', 'plate', 'repair', 'cell', 'gatling', 'missile', 'plate', 'core', 'shield', 'wing', 'drone', 'laser', 'plate', 'cell', 'wing'];
		const pool = [...wish];
		const use = order.filter((id) => {
			const i = pool.indexOf(id);
			if (i >= 0) pool.splice(i, 1);
			return i >= 0;
		});
		let best: Piece[] = [];
		let top = -1;
		for (let i = 0; i < 8; i++) {
			const one = assemble(Math.random, n, use);
			const r = inspect(one, tech).rating;
			if (r > top) [best, top] = [one, r];
		}
		lay(best);
		picked = null;
		holding = '';
		play('level');
		tell('按手头的零件拼好了，你再改改');
	}
	function buyPart(id: PartId) {
		const p = partOf(id)!;
		if (!buy(priceOf($save, p), (s) => add(s, `part.${id}`))) return play('no');
		play('coin');
	}
	function raise(id: PartId) {
		const lv = tech(id);
		if (lv >= TECH_MAX || alloy < techCost(lv)) return play('no');
		change((s) => {
			add(s, 'alloy.out', techCost(lv));
			atLeast(s, `pt.${id}`, lv + 1);
		});
		play('level');
	}
	function widen() {
		const cost = hullCost[nextHull];
		if (!cost || alloy < cost) return play('no');
		const next = pieces.map((p) => ({ ...p }));
		change((s) => {
			add(s, 'alloy.out', cost);
			atLeast(s, 'hull', nextHull);
			write(s, `ship.${slot}`, writeShip(next));
		});
		play('win');
		tell(`船台扩到 ${hulls[nextHull]} × ${hulls[nextHull]}`);
	}

	// ---- a duel ----
	function begin(test: boolean) {
		if (!report.ready) {
			tell('至少要有驾驶舱和一门能开火的炮');
			return play('no');
		}
		fightStage = test ? 0 : stage;
		const other: Piece[] = test ? [{ id: 'cockpit', x: 1, y: 2, r: 0 }, { id: 'plate', x: 0, y: 0, r: 0 }, { id: 'plate', x: 2, y: 0, r: 1 }] : rival.pieces;
		fight = duel(vessel(pieces, n, 1, tech), vessel(other, test ? 4 : rival.n, test ? 12 : rival.mul), seeded((Date.now() ^ (Math.random() * 1e9)) >>> 0), test);
		result = null;
		paused = false;
		holdClose.set(() => (paused = true));
		play('ult');
	}
	function finish() {
		if (!fight || result) return;
		holdClose.set(null);
		const won = fight.over === 1;
		const test = fightStage === 0;
		const gift = !test && won && (fightStage % 5 === 0 || Math.random() < 0.35) ? parts[1 + Math.floor(Math.random() * (parts.length - 1))].id : '';
		const pay = test ? 0 : won ? winCoins(fightStage) : 12;
		result = { won, coins: pay, gift, dealt: Math.round(fight.dealt) };
		change((s) => {
			if (!test) {
				earn(s, pay);
				add(s, 'duel.n');
				addToday(s, 'duel');
				if (won) atLeast(s, 'duel.stage', fightStage);
			}
			if (gift) add(s, `part.${gift}`);
		});
		if (won) buzz([40, 40, 80]);
	}
	const stop = () => {
		fight = null;
		result = null;
		paused = false;
		holdClose.set(null);
	};
	let news = $taskNews;
	$: if ($taskNews !== news) {
		news = $taskNews;
		if (fight) paused = true;
	}

	onMount(() => {
		let last = performance.now();
		const loop = (now: number) => {
			frame = requestAnimationFrame(loop);
			const real = Math.min(0.05, (now - last) / 1000);
			last = now;
			if (fight && arena) {
				if (!paused && !result) {
					for (let i = 0; i < (fast ? 3 : 1); i++) step(fight, real);
					for (const sound of fight.sounds) play(sound);
					fight.sounds.length = 0;
					if (fight.over) finish();
					fight = fight;
				}
				const ctx = arena.getContext('2d', { alpha: false });
				if (ctx) drawDuel(ctx, fight, fitCanvas(arena, 2), now / 1000);
			} else if (canvas && tab === 'build') {
				const ctx = canvas.getContext('2d');
				if (!ctx) return;
				const size = fitCanvas(canvas, 2);
				const c = cellPx(size.w, size.h);
				ctx.setTransform(size.dpr, 0, 0, size.dpr, 0, 0);
				ctx.clearRect(0, 0, size.w, size.h);
				ctx.translate((size.w - c * n) / 2, (size.h - c * (n + 0.5)) / 2);
				drawYard(ctx, drag?.moved ? pieces.filter((p) => p !== drag?.piece) : pieces, n, c, report.trouble, { picked: drag?.moved ? null : chosen, ghost, reach: true, time: now / 1000 });
			}
		};
		frame = requestAnimationFrame(loop);
	});
	onDestroy(() => {
		cancelAnimationFrame(frame);
		clearTimeout(noteTimer);
		holdClose.set(null);
	});
	const pct = (v: number) => `${Math.round(v * 100)}%`;
	$: worst = [...report.trouble.entries()][0];
</script>

<svelte:window on:keydown={(e) => { if (e.code === 'KeyR' && !fight) rotate(); }} />

{#if fight}
	<div class="fight">
		<canvas bind:this={arena} aria-label="对战"></canvas>
		<div class="line">
			<span class="side"><b>我的船</b><span class="g-bar"><i style:width={pct(partLeft(fight.ships[0]))}></i></span></span>
			<span class="side"><b>{fightStage ? rival.name : '靶船'}</b><span class="g-bar is-foe"><i style:width={pct(partLeft(fight.ships[1]))}></i></span></span>
			<button type="button" class="g-btn is-small" on:click={() => { fast = !fast; play('tap'); }}>{fast ? '三倍速' : '一倍速'}</button>
			<button type="button" class="g-round" aria-label="暂停" on:click={() => (paused = true)}><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M7 5v10M13 5v10" /></svg></button>
		</div>
		{#if result}
			<div class="g-veil">
				<div class="g-sheet">
					{#if fightStage}
						<h3>{result.won ? '赢了！' : '船被打散了'}</h3>
						<p>{result.won ? `第 ${fightStage} 场拿下` : '看看是缺装甲、缺电，还是炮太少，改一改再来'}</p>
						<p class="gain"><img src={artUrl('icon-coin')} alt="星币" />+{result.coins}</p>
						{#if result.gift}<p class="gift"><img src={artUrl(`part-${result.gift}`)} alt="" />捡到一个{partOf(result.gift)?.name}</p>{/if}
					{:else}
						<h3>试飞报告</h3>
						<p>{Math.round(fight.t)} 秒打出 {result.dealt} 伤害，平均每秒 {(result.dealt / Math.max(1, fight.t)).toFixed(1)}</p>
					{/if}
					<div class="g-acts">
						{#if fightStage}<button type="button" class="g-btn is-gold" on:click={() => begin(false)}>{result.won ? `打第 ${stage} 场` : '再打一次'}</button>{/if}
						<button type="button" class="g-btn" on:click={stop}>回船台</button>
					</div>
				</div>
			</div>
		{:else if paused}
			<div class="g-veil"><div class="g-sheet"><h3>先停一下</h3><div class="g-acts"><button type="button" class="g-btn is-mint" on:click={() => (paused = false)}>继续</button><button type="button" class="g-btn" on:click={stop}>不打了</button></div></div></div>
		{/if}
	</div>
{:else}
	<div class="yard" style:--sky={`url(${artUrl('space-2')})`}>
		<div class="g-tabs">
			<button type="button" aria-pressed={tab === 'build'} on:click={() => (tab = 'build')}>拼船</button>
			<button type="button" aria-pressed={tab === 'shop'} on:click={() => (tab = 'shop')}>零件铺</button>
			<button type="button" aria-pressed={tab === 'fight'} on:click={() => (tab = 'fight')}>出战</button>
		</div>
		{#if tab === 'build'}
			<div class="bench">
				<div class="field">
					<canvas bind:this={canvas} aria-label="船台" on:pointerdown={down} on:pointermove={move} on:pointerup={up} on:pointercancel={() => { drag = null; ghost = null; }} on:pointerleave={() => { if (!drag) ghost = null; }}></canvas>
					{#if note}<div class="note" role="status">{note}</div>{/if}
				</div>
				<aside>
					<div class="g-card stats">
						<div class="top"><b class="rating">{report.rating}</b><small>战力</small>
							<span class="slots" role="group" aria-label="图纸">{#each [...Array(SHIPS_KEPT).keys()] as i}<button type="button" aria-pressed={slot === i} aria-label={`第 ${i + 1} 张图纸`} on:click={() => { change((s) => prefer(s, 'ship.slot', i)); picked = null; play('tap'); }}>{i + 1}</button>{/each}</span>
						</div>
						<ul>
							<li class:is-bad={report.used >= report.made && report.trouble.size > 0}><img src={artUrl('icon-battery')} alt="" />电 {report.used} / {report.made}</li>
							<li><img src={artUrl('icon-sword')} alt="" />每秒 {report.dps}</li>
							<li><img src={artUrl('icon-heart')} alt="" />结实 {report.hp}</li>
							<li><img src={artUrl('icon-armor')} alt="" />护盾 {report.shield}</li>
							<li><img src={artUrl('icon-boot')} alt="" />躲闪 {pct(report.dodge)}</li>
						</ul>
						{#if chosen}
							{@const k = partOf(chosen.id)}
							{@const bad = report.trouble.get(chosen)}
							<p class:is-bad={bad}><b>{k?.name}</b> {bad ? troubleText[bad] : k?.note}</p>
							<div class="acts">
								{#if k?.turns}<button type="button" class="g-btn is-small" on:click={rotate}>转个方向</button>{/if}
								{#if chosen.id !== 'cockpit'}<button type="button" class="g-btn is-small" on:click={drop}>拆下</button>{/if}
							</div>
						{:else if worst}
							<p class="is-bad"><b>{partOf(worst[0].id)?.name}</b> {troubleText[worst[1]]}</p>
						{:else}<p>选零件，点格子放下；拖着能挪，拖出去就拆掉。</p>{/if}
					</div>
					<div class="tray">
						{#each parts as p (p.id)}
							{@const have = left(p.id)}
							<button type="button" class:is-on={holding === p.id} class:is-out={have <= 0} title={p.note} on:click={() => hold(p.id)}>
								<img src={artUrl(`part-${p.id}`)} alt="" /><b>{p.name}</b><em>{have}</em>
							</button>
						{/each}
					</div>
					<div class="acts">
						{#if holding && partOf(holding)?.turns}<button type="button" class="g-btn is-small is-sky" on:click={rotate}>转个方向</button>{/if}
						<button type="button" class="g-btn is-small" on:click={auto}>帮我拼一艘</button>
						<button type="button" class="g-btn is-small is-mint" on:click={() => begin(true)}>试飞</button>
						<button type="button" class="g-btn is-small is-coral" on:click={() => (tab = 'fight')}>出战</button>
					</div>
				</aside>
			</div>
		{:else if tab === 'shop'}
			<div class="g-roll">
				<div class="grid">
					<section class="g-card">
						<div class="cap"><h3>零件铺</h3><small>星币买零件，合金改良（全船这种零件都变强）。真任务的补给箱里也会有</small></div>
						<div class="mods">
							{#each parts as p (p.id)}
								{@const lv = tech(p.id)}
								<div class="mod">
									<img src={artUrl(`part-${p.id}`)} alt="" />
									<div><b>{p.name}</b> <span class="g-tag">有 {stockOf($save, p.id)}</span><small>{p.note}</small></div>
									<span class="pay">
										{#if p.id !== 'cockpit'}<button type="button" class="g-btn is-small is-gold" disabled={coins < priceOf($save, p)} aria-label={`买${p.name}`} on:click={() => buyPart(p.id)}><img src={artUrl('icon-coin')} alt="星币" />{priceOf($save, p)}</button>{/if}
										{#if lv < TECH_MAX}<button type="button" class="g-btn is-small is-mint" disabled={alloy < techCost(lv)} aria-label={`改良${p.name}`} on:click={() => raise(p.id)}>Lv.{lv} ↑<img src={artUrl('icon-alloy')} alt="合金" />{techCost(lv)}</button>{:else}<b>改良满级</b>{/if}
									</span>
								</div>
							{/each}
						</div>
					</section>
					<section class="g-card go">
						<img src={artUrl('icon-blueprint')} alt="" />
						<div><h3>船台 {n} × {n}</h3><small>{hulls[nextHull] ? `扩到 ${hulls[nextHull]} × ${hulls[nextHull]}，能放更多零件` : '已经是最大的船台'}</small></div>
						{#if hulls[nextHull]}<button type="button" class="g-btn is-mint" disabled={alloy < hullCost[nextHull]} on:click={widen}><img src={artUrl('icon-alloy')} alt="合金" />{hullCost[nextHull]}</button>{/if}
					</section>
				</div>
			</div>
		{:else}
			<div class="g-roll">
				<div class="grid">
					<section class="g-card go">
						<img src={artUrl(rival.boss ? 'boss-2' : 'icon-sword')} alt="" />
						<div><h3>第 {stage} 场 · {rival.name}</h3><small>对方战力约 {rivalRating}，你的 {report.rating}。赢了得 {winCoins(stage)} 星币{rival.boss ? '，一定捡到零件' : ''}</small></div>
						<button type="button" class="g-btn is-coral" on:click={() => begin(false)}>开战</button>
					</section>
					<section class="g-card go">
						<img src={artUrl('ship-0')} alt="" />
						<div>
							<h3>开它去远征</h3>
							<small>用自己拼的船飞星际远征：伤害 +{pct(craft.hurt)}，生命 +{craft.hp}，速度 +{pct(craft.speed)}</small>
						</div>
						<button type="button" class="g-btn" class:is-mint={useOwn} aria-pressed={useOwn} on:click={() => { change((s) => prefer(s, 'ownship', !useOwn)); play('snap'); }}>{useOwn ? '正在用' : '换上'}</button>
					</section>
					<p class="log">打过 {num($save, 'duel.n')} 场 · 赢到第 {stage - 1} 场</p>
				</div>
			</div>
		{/if}
	</div>
{/if}

<style>
	.yard {
		display: flex;
		flex: 1;
		flex-direction: column;
		min-height: 0;
		background: var(--sky) center / 620px;
	}
	.bench {
		display: grid;
		flex: 1;
		grid-template-columns: minmax(0, 1fr) minmax(280px, 340px);
		gap: 10px;
		min-height: 0;
		padding: 10px;
	}
	.field {
		position: relative;
		min-height: 0;
	}
	canvas {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		touch-action: none;
		cursor: pointer;
	}
	aside {
		display: flex;
		flex-direction: column;
		gap: 10px;
		min-height: 0;
	}
	.stats {
		padding: 9px 12px;
	}
	.top {
		display: flex;
		align-items: baseline;
		gap: 5px;
	}
	.rating {
		font-size: 28px;
		font-weight: 900;
		line-height: 1;
	}
	.slots {
		display: flex;
		gap: 5px;
		margin-left: auto;
	}
	.slots button {
		width: 32px;
		height: 32px;
		border: 2px solid var(--ink);
		border-radius: 10px;
		background: #e9e0fb;
		color: var(--ink);
		font-weight: 900;
		cursor: pointer;
	}
	.slots button[aria-pressed='true'] {
		background: var(--gold);
	}
	ul {
		display: flex;
		flex-wrap: wrap;
		gap: 3px 12px;
		margin: 7px 0 4px;
		padding: 0;
		list-style: none;
		font-size: 13px;
		font-weight: 800;
	}
	li {
		display: flex;
		align-items: center;
		gap: 3px;
	}
	li img {
		width: 18px;
	}
	.stats p {
		min-height: 40px;
		margin: 0;
		font-size: 13px;
	}
	.is-bad {
		color: #d02f2f;
	}
	.tray {
		display: grid;
		flex: 1;
		grid-template-columns: repeat(auto-fill, minmax(72px, 1fr));
		align-content: start;
		gap: 7px;
		min-height: 0;
		overflow: auto;
	}
	.tray button {
		position: relative;
		display: grid;
		justify-items: center;
		padding: 4px 2px;
		border: 3px solid var(--ink);
		border-radius: 14px;
		background: var(--paper);
		color: var(--ink);
		cursor: pointer;
	}
	.tray button.is-on {
		background: #ffe08a;
	}
	.tray button.is-out {
		opacity: 0.5;
	}
	.tray img {
		width: 40px;
		height: 40px;
		object-fit: contain;
	}
	.tray b {
		font-size: 11.5px;
		line-height: 1.2;
	}
	.tray em {
		position: absolute;
		top: 1px;
		right: 5px;
		font-size: 12px;
		font-style: normal;
		font-weight: 900;
	}
	.acts {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
		padding-bottom: 5px;
	}
	.note {
		position: absolute;
		bottom: 8px;
		left: 50%;
		width: max-content;
		max-width: 92%;
		padding: 5px 16px;
		border: 3px solid var(--ink);
		border-radius: 999px;
		background: var(--gold);
		font-weight: 850;
		transform: translateX(-50%);
		pointer-events: none;
	}
	.grid {
		display: grid;
		gap: 12px;
		padding: 12px;
	}
	.cap {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: 0 10px;
		margin-bottom: 8px;
	}
	h3 {
		margin: 0;
		font-size: 16px;
		font-weight: 900;
	}
	.mods {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(380px, 100%), 1fr));
		gap: 10px 18px;
	}
	.mod {
		display: flex;
		align-items: center;
		gap: 10px;
	}
	.mod > img {
		width: 46px;
		height: 46px;
		object-fit: contain;
	}
	.mod > div {
		flex: 1;
		min-width: 0;
	}
	.mod small {
		display: block;
		line-height: 1.3;
	}
	.pay {
		display: grid;
		gap: 7px;
		padding-bottom: 3px;
	}
	.go {
		display: flex;
		align-items: center;
		gap: 12px;
	}
	.go > img {
		width: 64px;
		height: 64px;
		object-fit: contain;
	}
	.go > div {
		flex: 1;
		min-width: 0;
	}
	.log {
		margin: 0;
		color: #fff;
		font-weight: 800;
		text-align: center;
	}
	.fight {
		position: relative;
		flex: 1;
		min-height: 0;
		background: #1b1040;
	}
	.line {
		position: absolute;
		inset: 8px 10px auto;
		display: flex;
		align-items: center;
		gap: 10px;
		color: #fff;
	}
	.side {
		flex: 1;
		min-width: 0;
		text-shadow: 0 1px 0 var(--ink);
	}
	.side .g-bar {
		display: block;
	}
	.side .is-foe i {
		background: #ff6a5c;
	}
	.gain,
	.gift {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 5px;
		font-size: 20px;
		font-weight: 900;
	}
	.gain img {
		width: 30px;
	}
	.gift {
		font-size: 15px;
	}
	.gift img {
		width: 40px;
	}
	@media (max-width: 699px) {
		.bench {
			grid-template-columns: minmax(0, 1fr);
			grid-template-rows: minmax(0, 1fr) auto;
			gap: 6px;
			padding: 6px 8px 10px;
		}
		aside {
			gap: 7px;
		}
		.tray {
			display: flex;
			overflow-x: auto;
			padding-bottom: 2px;
		}
		.tray button {
			flex: 0 0 68px;
		}
		.stats p {
			min-height: 0;
		}
		.stats {
			padding: 6px 10px;
		}
		ul {
			margin: 4px 0 2px;
			gap: 1px 9px;
			font-size: 12px;
		}
		.go {
			flex-wrap: wrap;
		}
		.go .g-btn {
			width: 100%;
			margin-bottom: 4px;
		}
	}
</style>
