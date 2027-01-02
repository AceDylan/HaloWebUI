<script lang="ts">
	import { onDestroy } from 'svelte';
	import { artUrl } from './art';
	import {
		boardOf,
		DAILY_PIPE_COINS,
		DAILY_PIPE_KEY,
		DAILY_PIPE_PERFECT_BONUS,
		DAILY_PIPE_SHARDS,
		dailyBoardOf,
		hintTileOf,
		LEVELS,
		litOf,
		PIPE_COINS,
		solved,
		starsFor,
		undoTurn,
		type Board
	} from './pipes';
	import { CLEAR_BONUS, type Route } from './cargo-data';
	import { add, addToday, atLeast, change, earn, num, save, today } from './save';
	import { buzz, play } from './sfx';

	/** Real scheduled task routes from Cargo.svelte, mapped onto the puzzle's planets. */
	export let routes: Route[] = [];
	export let onBackToMap: (() => void) | null = null;

	const MAX_HINTS = 2;
	let mode: 'stage' | 'daily' = 'stage';
	let level = num($save, 'pipe.level');
	let board: Board = boardOf(level);
	let taps = 0;
	let history: number[] = [];
	let hintsLeft = MAX_HINTS;
	let hintCell = -1;
	let streak = 0;
	let restarted = false;
	let won: { stars: number; coins: number; shards: number; dailyFirst?: boolean } | null = null;
	let timer: ReturnType<typeof setTimeout>;
	let hintTimer: ReturnType<typeof setTimeout>;

	$: lit = litOf(board);
	$: reached = board.planets.filter((p) => lit.has(p)).length;
	$: planetRoutes = Object.fromEntries(
		board.planets.map((cell, idx) => [cell, routes[idx] ?? null])
	) as Record<number, Route | null>;
	$: hasFaultPlanet = board.planets.some((cell) => planetRoutes[cell]?.late && planetRoutes[cell]?.on);
	$: top = num($save, 'pipe.level');
	$: open = today($save, 'pipe') > 0;
	$: dailyDone = today($save, DAILY_PIPE_KEY) > 0;

	function resetBoard(nextBoard: Board, isManualRestart = false) {
		clearTimeout(timer);
		clearTimeout(hintTimer);
		board = nextBoard;
		taps = 0;
		history = [];
		hintsLeft = MAX_HINTS;
		hintCell = -1;
		won = null;
		restarted = isManualRestart;
		if (isManualRestart) streak = 0;
	}
	function load(n: number, isManualRestart = false) {
		mode = 'stage';
		level = n;
		resetBoard(boardOf(n), isManualRestart);
	}
	function openDaily(isManualRestart = false) {
		mode = 'daily';
		resetBoard(dailyBoardOf(), isManualRestart);
		play('tap');
	}
	function turn(i: number) {
		if (won || !board.base[i] || board.base[i] === 15) return;
		board.turns[i]++;
		history = [...history, i];
		if (hintCell === i) hintCell = -1;
		taps++;
		board = board;
		const now = litOf(board);
		play(now.size > lit.size ? 'gem' : 'tap', 1 + board.planets.filter((p) => now.has(p)).length * 0.06);
		if (solved(board, now)) win();
	}
	function undo() {
		if (won || !history.length) return;
		const nextHistory = [...history];
		const reverted = undoTurn(board, nextHistory);
		if (reverted === null) return;
		history = nextHistory;
		taps = Math.max(0, taps - 1);
		board = board;
		play('tap', 0.85);
	}
	function askHint() {
		if (won || hintsLeft <= 0) return void play('no');
		const target = hintTileOf(board);
		if (target < 0) return void play('no');
		hintsLeft -= 1;
		hintCell = target;
		clearTimeout(hintTimer);
		hintTimer = setTimeout(() => (hintCell = -1), 1600);
		play('gem');
	}
	function win() {
		const stars = starsFor(board, taps);
		if (!restarted) streak += 1;
		if (mode === 'daily') {
			const first = !today($save, DAILY_PIPE_KEY);
			const coins = first ? DAILY_PIPE_COINS + (stars === 3 ? DAILY_PIPE_PERFECT_BONUS : 0) : 0;
			const shards = first ? DAILY_PIPE_SHARDS : 0;
			change((s) => {
				addToday(s, 'pipe');
				if (first) {
					addToday(s, DAILY_PIPE_KEY);
					earn(s, coins);
					add(s, 'shard.in', shards);
				}
			});
			won = { stars, coins, shards, dailyFirst: first };
			play('win');
			buzz(40);
			return;
		}
		const first = level >= num($save, 'pipe.level');
		const coins = first ? PIPE_COINS(level, stars) : 10;
		change((s) => {
			addToday(s, 'pipe');
			atLeast(s, 'pipe.level', level + 1);
			if (level < LEVELS) atLeast(s, `pipe.s.${level}`, stars);
			earn(s, coins);
		});
		won = { stars, coins, shards: 0 };
		play('win');
		buzz(40);
	}
	onDestroy(() => {
		clearTimeout(timer);
		clearTimeout(hintTimer);
	});
	/** the piece as drawn: from the middle to each open side */
	const arms = (mask: number) => [mask & 1 ? 'M50 50V-2' : '', mask & 2 ? 'M50 50H102' : '', mask & 4 ? 'M50 50V102' : '', mask & 8 ? 'M50 50H-2' : ''].join('');
</script>

<section class="g-card">
	<div class="mode-row" role="group" aria-label="航线模式" data-halo-pipe-modes>
		<button type="button" class="g-btn is-small" class:is-gold={mode === 'stage'} aria-pressed={mode === 'stage'} data-halo-pipe-mode="stage" on:click={() => load(level)}>闯关模式</button>
		<button type="button" class="g-btn is-small" class:is-gold={mode === 'daily'} aria-pressed={mode === 'daily'} data-halo-pipe-mode="daily" on:click={() => openDaily()}>
			今日星图挑战{dailyDone ? '（已通）' : ` +${DAILY_PIPE_COINS}`}
		</button>
	</div>
	<div class="cap">
		<div>
			<h3>{mode === 'daily' ? '今日星图挑战' : `第 ${level + 1} 关`}</h3>
			<small>
				{#if mode === 'daily'}
					{dailyDone
						? '今日星图赏金已领，随时可重玩冲三星步数。'
						: `今日固定星图：首次接通奖 +${DAILY_PIPE_COINS} 星币、+${DAILY_PIPE_SHARDS} 碎片（三星再加 +${DAILY_PIPE_PERFECT_BONUS}），同时点亮今日货运加成。`}
				{:else}
					点轨道转一下，把每颗星球都接到星港。{open ? '今天的航道已经疏通。' : `今天通过一关，全部货运 +${CLEAR_BONUS * 100}%。`}
				{/if}
			</small>
		</div>
		<span class="g-tag">接通 {reached} / {board.planets.length}</span>
		<span class="g-tag">转了 {taps} 下 · 最少 {board.par}</span>
		{#if streak >= 2}<span class="g-tag is-streak" data-halo-pipe-streak={streak}>连胜 ×{streak}</span>{/if}
	</div>
	<div class="board" style:--w={board.w} style:--r={board.w / board.h}>
		{#each board.base as mask, i (`${mode}.${level}.${i}`)}
			{@const route = planetRoutes[i]}
			<button
				type="button"
				class:is-lit={lit.has(i)}
				class:is-hint={hintCell === i}
				class:is-fault={Boolean(route?.late && route?.on)}
				data-halo-pipe-cell={i}
				title={route ? `真实定时任务：${route.name}${route.late ? '（上次异常）' : ''}` : undefined}
				aria-label={i === board.port
					? '星港'
					: board.planets.includes(i)
						? `${route ? `定时任务「${route.name}」星球` : '星球'}，${lit.has(i) ? '已接通' : '没接通'}`
						: '轨道'}
				on:click={() => turn(i)}
			>
				<svg viewBox="0 0 100 100" aria-hidden="true" style:transform={`rotate(${board.turns[i] * 90}deg)`}><path class="edge" d={arms(mask)} /><path class="rail" d={arms(mask)} /></svg>
				{#if i === board.port}<img src={artUrl('cargo-station')} alt="" />{:else if board.planets.includes(i)}<img src={artUrl(`planet-${(i + level) % 12}`)} alt="" />{#if route}<em class="p-tag" data-halo-pipe-route={route.id}>{route.name.slice(0, 4)}</em>{/if}{/if}
			</button>
		{/each}
	</div>
	<div class="acts">
		{#if won}
			<b class="yes">
				全接通了 <span>{'★'.repeat(won.stars)}<i>{'★'.repeat(3 - won.stars)}</i></span>
				{#if won.coins} +{won.coins} 星币{/if}{#if won.shards} · +{won.shards} 碎片{/if}
			</b>
			{#if hasFaultPlanet && onBackToMap}
				<button type="button" class="g-btn is-small is-coral" data-halo-pipe-fix-map on:click={onBackToMap}>回航线图修故障航线 ›</button>
			{/if}
			{#if mode === 'daily'}
				<button type="button" class="g-btn is-small" on:click={() => openDaily(false)}>再刷一次</button>
				<button type="button" class="g-btn is-small is-gold" on:click={() => load(level)}>回闯关模式</button>
			{:else}
				<button type="button" class="g-btn is-small" on:click={() => load(level)}>再来一次</button>
				<button type="button" class="g-btn is-small is-gold" on:click={() => load(level + 1)}>下一关</button>
			{/if}
		{:else if mode === 'daily'}
			<button type="button" class="g-btn is-small is-sky" disabled={hintsLeft <= 0} data-halo-pipe-hint on:click={askHint}>脉冲提示 ({hintsLeft})</button>
			<button type="button" class="g-btn is-small" disabled={!history.length} data-halo-pipe-undo on:click={undo}>撤回一步</button>
			<button type="button" class="g-btn is-small" on:click={() => openDaily(true)}>重来</button>
		{:else}
			<button type="button" class="g-btn is-small is-sky" disabled={hintsLeft <= 0} data-halo-pipe-hint on:click={askHint}>脉冲提示 ({hintsLeft})</button>
			<button type="button" class="g-btn is-small" disabled={!history.length} data-halo-pipe-undo on:click={undo}>撤回一步</button>
			<button type="button" class="g-btn is-small" disabled={level === 0} on:click={() => load(level - 1)}>上一关</button>
			<button type="button" class="g-btn is-small" on:click={() => load(level, true)}>重来</button>
			<button type="button" class="g-btn is-small" disabled={level >= top} on:click={() => load(level + 1)}>下一关</button>
		{/if}
	</div>
</section>

<style>
	.cap {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px 8px;
		margin-bottom: 9px;
	}
	.mode-row {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
		margin-bottom: 10px;
	}
	.cap div {
		flex: 1 1 220px;
	}
	h3 {
		margin: 0;
		font-size: 17px;
		font-weight: 900;
	}
	.is-streak {
		background: #ffe38f;
		color: #5e3a00;
	}
	.board button.is-hint {
		outline: 3.5px solid #ff7a45;
		box-shadow: 0 0 0 3px rgba(255, 198, 61, 0.7);
		z-index: 2;
	}
	.board button.is-fault {
		box-shadow: inset 0 0 0 2px #ff5a4f;
	}
	.p-tag {
		position: absolute;
		bottom: 1px;
		left: 2px;
		right: 2px;
		overflow: hidden;
		border-radius: 5px;
		background: rgba(20, 11, 39, 0.78);
		color: #fff8e6;
		font-size: 9px;
		font-style: normal;
		font-weight: 800;
		line-height: 1.25;
		text-align: center;
		text-overflow: ellipsis;
		white-space: nowrap;
		pointer-events: none;
	}
	.board {
		display: grid;
		grid-template-columns: repeat(var(--w), 1fr);
		gap: 3px;
		width: min(100%, 520px, calc((100dvh - 330px) * var(--r)));
		min-width: min(100%, 260px);
		margin: 0 auto;
		padding: 6px;
		border: 3px solid var(--ink);
		border-radius: 18px;
		background: #2b1c66;
	}
	.board button {
		position: relative;
		aspect-ratio: 1;
		min-width: 0;
		padding: 0;
		border: 0;
		border-radius: 10px;
		background: rgba(255, 255, 255, 0.09);
		cursor: pointer;
		touch-action: manipulation;
	}
	.board button.is-lit {
		background: rgba(125, 255, 210, 0.2);
	}
	svg {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		overflow: visible;
		transition: transform 0.14s;
	}
	path {
		fill: none;
		stroke-linecap: round;
	}
	.edge {
		stroke: #180c3c;
		stroke-width: 32;
	}
	.rail {
		stroke: #8f7fc9;
		stroke-width: 18;
	}
	.is-lit .rail {
		stroke: #6df0c2;
	}
	.board img {
		position: absolute;
		inset: 12%;
		width: 76%;
		height: 76%;
		object-fit: contain;
		filter: grayscale(0.85) brightness(0.8);
	}
	.is-lit img {
		filter: none;
	}
	.acts {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: center;
		gap: 9px;
		margin-top: 11px;
	}
	.yes span {
		color: #ee9d12;
	}
	.yes i {
		color: #d9cce6;
		font-style: normal;
	}
	@media (prefers-reduced-motion: reduce) {
		svg {
			transition: none;
		}
	}
</style>
