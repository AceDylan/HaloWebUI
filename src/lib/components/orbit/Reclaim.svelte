<script lang="ts">
	// 开荒: the board (reclaim.ts). Its homes go to 数字城区. What moves here plays out what was already
	// reckoned and kept; a tap while it moves skips to the end.
	import { onDestroy, onMount, tick } from 'svelte';
	import { artUrl } from './art';
	import { decorOf } from './base-data';
	import {
		album,
		bestMoveOf,
		canMerge,
		claimReclaimMilestone,
		countStep,
		CRYSTAL,
		crystalAs,
		dayGoal,
		endRun,
		type Event,
		FIRST_HOME,
		HAMMER,
		JELLY,
		keepRun,
		keepsake,
		N,
		NAMES,
		NOTES,
		OPEN,
		pieceArt,
		reclaimCodexOf,
		ROCK,
		type Run,
		runOf,
		SLIME,
		start,
		step,
		swap,
		type Tool,
		toolPrice,
		undone,
		withTool
	} from './reclaim';
	import { dayKey } from './rand';
	import { buy, change, coinsOf, num, save, today } from './save';
	import { buzz, play } from './sfx';
	import { calm, sheetOpen } from './ui';

	/** back to the city; `home`: what came along, ready to be put down */
	export let onClose: (home?: string) => void;

	let run: Run | null = runOf($save);
	let before: Run | null = null;
	let shown = run ? [...run.b] : [];
	let screen: 'menu' | 'play' = run?.turn ? 'play' : 'menu';
	let asking = false;
	let sure: '' | 'free' | 'day' = '';
	let prize = 0;
	let lastCheer = '';
	let stowed = '';
	let claimNote = '';
	let moving = 0;
	let board: HTMLElement;
	const still = calm();

	const day = dayKey();
	const goal = dayGoal(day);
	$: coins = coinsOf($save);
	$: mapDone = today($save, 'reclaim.map') > 0;
	$: kinds = album($save);
	$: codex = reclaimCodexOf($save);
	$: home = run ? keepsake(run) : 0;
	$: bestMove = bestMoveOf(run);
	$: bestCell =
		bestMove && (bestMove.chain >= 2 || bestMove.made >= FIRST_HOME || bestMove.optionsCount >= 2)
			? bestMove.cell
			: -1;
	$: tip = !run ? '' : NOTES[run.cur] ?? (run.b.some((p) => OPEN[p]) ? '点一下宝箱，把钱拿出来' : run.turn < 3 ? '会亮的格子，放下去就能合成' : home ? `收工能带走${NAMES[home]}` : '');
	const hints = (b: readonly number[], now: Run | null) =>
		b.map((p, c) => !!now && !now.over && !p && now.cur !== HAMMER && (now.cur === CRYSTAL ? crystalAs(b, c) !== ROCK || canMerge(b, c, ROCK) : canMerge(b, c, now.cur)));
	$: lit = hints(shown, run);

	function takeMilestone(id: string) {
		let reward: { coins: number; candy: number } | null = null;
		change((s) => {
			reward = claimReclaimMilestone(s, id);
		});
		if (!reward) return;
		const got = reward as { coins: number; candy: number };
		claimNote = `图鉴达成：+${got.coins} 星币，+${got.candy} 星糖`;
		play('win');
		buzz(24);
	}

	onMount(() => sheetOpen(back));
	onDestroy(() => moving++);

	function back() {
		moving++;
		if (asking) asking = false;
		else if (screen === 'play') screen = 'menu';
		else onClose();
	}
	function begin(date: string) {
		const kind = date ? 'day' : 'free';
		if (run?.turn && sure !== kind) return void (sure = kind);
		moving++;
		const played = !!run?.turn;
		run = start(date ? goal.seed : Math.floor(Math.random() * 2 ** 32), date);
		const fresh = run;
		let brought = '';
		change((s) => {
			if (played) brought = endRun(s);
			keepRun(s, fresh);
		});
		before = null;
		shown = [...run.b];
		asking = false;
		sure = '';
		prize = 0;
		// the home of the last board is not lost: it waits in the store
		const home = brought || stowed;
		stowed = '';
		lastCheer = home ? `上一局的${decorOf(home)?.name}放进星港仓库了` : '';
		screen = 'play';
		play('snap');
	}
	function resume() {
		shown = run ? [...run.b] : [];
		lastCheer = '';
		screen = 'play';
		play('tap');
	}
	const openDay = () => (run && run.date === day ? resume() : begin(day));

	// ---- what moves ----
	const cellAt = (c: number) => board?.children[c] as HTMLElement | undefined;
	const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
	function slide(from: number, to: number, ms: number) {
		const [a, b] = [cellAt(from)?.getBoundingClientRect(), cellAt(to)?.getBoundingClientRect()];
		const img = cellAt(from)?.querySelector('img');
		if (a && b) img?.animate?.([{ transform: 'none' }, { transform: `translate(${b.left - a.left}px, ${b.top - a.top}px)` }], { duration: ms, easing: 'ease-in', fill: 'forwards' });
	}
	async function pop(c: number, big = false) {
		await tick();
		cellAt(c)?.querySelector('img')?.animate?.([{ transform: 'scale(.3)' }, { transform: `scale(${big ? 1.32 : 1.14})`, offset: 0.6 }, { transform: 'none' }], { duration: big ? 260 : 170, easing: 'ease-out' });
	}
	async function show(events: Event[], end: number[]) {
		const mine = ++moving;
		const put = (changes: Record<number, number>) => (shown = shown.map((p, c) => changes[c] ?? p));
		for (const e of events) {
			if (e.type === 'put') {
				put({ [e.to]: e.piece });
				play('tap', 1.2);
				void pop(e.to);
			} else if (e.type === 'smash') {
				put({ [e.to]: e.piece === SLIME ? JELLY : 0 });
				play('hit');
			} else if (e.type === 'open') {
				put({ [e.to]: 0 });
				play('coin');
			} else if (e.type === 'merge') {
				if (!still) {
					for (const c of e.from) slide(c, e.to, 150);
					await wait(150);
					if (mine !== moving) return;
				}
				put({ ...Object.fromEntries(e.from.map((c) => [c, 0])), [e.to]: e.made });
				play(e.made >= 5 && e.made <= 9 ? 'level' : 'match', 1 + e.chain * 0.1);
				buzz(12);
				void pop(e.to, true);
				if (!still) await wait(130);
			} else if (e.type === 'trap') {
				put(Object.fromEntries(e.cells.map((c) => [c, JELLY])));
				play('gem');
				for (const c of e.cells) void pop(c);
			} else {
				if (!still) {
					slide(e.from, e.to, 120);
					await wait(125);
					if (mine !== moving) return;
				}
				put({ [e.from]: 0, [e.to]: SLIME });
			}
			if (mine !== moving) return;
		}
		shown = end;
	}
	function tap(c: number) {
		if (!run) return;
		moving++;
		shown = [...run.b];
		const next = step(run, c);
		if (!next) {
			play('no');
			cellAt(c)?.animate?.([{ transform: 'none' }, { transform: 'translateX(-4px)' }, { transform: 'translateX(4px)' }, { transform: 'none' }], { duration: 180 });
			return;
		}
		if (next.events[0].type !== 'open') before = run;
		run = next.run;
		const merges = next.events.filter(
			(e): e is Extract<Event, { type: 'merge' }> => e.type === 'merge'
		);
		if (merges.length) {
			const topChain = Math.max(...merges.map((m) => m.chain));
			const topMade = Math.max(...merges.map((m) => m.made));
			lastCheer =
				topChain >= 2
					? `${topChain} 连合！合成${NAMES[topMade]}`
					: topMade >= FIRST_HOME
						? `盖出了${NAMES[topMade]}！`
						: '';
		} else {
			lastCheer = '';
		}
		let won = false;
		change((s) => void (won = countStep(s, next.run, next.events)));
		if (won) {
			prize = goal.coins;
			play('win');
			buzz(40);
		}
		void show(next.events, [...next.run.b]);
	}
	function keep(next: Run) {
		moving++;
		run = next;
		shown = [...next.b];
		asking = false;
		change((s) => keepRun(s, next));
		play('snap');
	}
	function trade() {
		const next = run && swap(run);
		if (next) keep(next);
	}
	function use(tool: Tool) {
		if (!run || (tool === 'undo' && !before)) return;
		if (!buy(toolPrice(run, tool), () => {})) return play('no');
		keep(tool === 'undo' ? undone(run, before!) : withTool(run, tool));
		if (tool === 'undo') before = null;
	}
	function finish(again: boolean) {
		moving++;
		let brought = '';
		change((s) => void (brought = endRun(s)));
		run = before = null;
		asking = false;
		play('chest');
		stowed = again ? brought : '';
		if (again) begin('');
		else onClose(brought);
	}
	function arrows(e: KeyboardEvent, c: number) {
		const to = { ArrowLeft: c - 1, ArrowRight: c + 1, ArrowUp: c - N, ArrowDown: c + N }[e.key];
		if (to === undefined || !cellAt(to)) return;
		e.preventDefault();
		cellAt(to)?.focus();
	}
	const tools: Array<[Tool, string, string]> = [['undo', '退一步', ''], ['crystal', '水晶', pieceArt(CRYSTAL)], ['hammer', '锤子', pieceArt(HAMMER)]];
</script>

<div class="reclaim">
	<div class="bar">
		<button type="button" class="g-btn is-small" on:click={back}>‹ {screen === 'play' ? '开荒首页' : '回星港'}</button>
		<b>{screen === 'play' && run?.date ? '今日地图' : '开荒'}</b>
	</div>
	{#if screen === 'menu' || !run}
		<div class="g-roll menu">
			<section class="g-card">
				<h3>三个一样的挨在一起，就长成更高一级</h3>
				<p>从草丛一路盖到天空城。盖出的房子，收工时能带一座回数字城区住人、赚星币。</p>
				<div class="chain" aria-hidden="true">{#each [1, 2, 3, 4, 5, 6, 7, 8, 9] as p (p)}<img src={artUrl(pieceArt(p))} alt="" />{/each}</div>
				<div class="row">
					{#if run}<button type="button" class="g-btn is-mint" on:click={resume}>接着下 · {run.score.toLocaleString('en-US')} 分</button>{/if}
					<button type="button" class="g-btn" class:is-mint={!run} on:click={() => begin('')}>{sure === 'free' ? '这局先收工，再点一次重开' : run ? '重开一局' : '开一局'}</button>
					<button type="button" class="g-btn is-gold" on:click={openDay}>{sure === 'day' ? '手上这局先收工，再点一次开图' : `今日地图：盖出${NAMES[goal.piece]}${mapDone ? '（已完成）' : ` +${goal.coins}`}`}</button>
				</div>
			</section>
			<section class="g-card">
				<h3>我的纪录</h3>
				<p>最高 {num($save, 'rc.best').toLocaleString('en-US')} 分 · 开过 {num($save, 'rc.games')} 局 · 合成 {num($save, 'rc.merges').toLocaleString('en-US')} 次</p>
				<div class="codex" data-halo-rc-codex>
					<span class="codex-tag">房型图鉴 {codex.unlocked}/{codex.total}</span>
					{#each codex.milestones as m (m.id)}
						{#if m.claimable}
							<button
								type="button"
								class="g-btn is-small is-gold"
								data-halo-rc-claim={m.id}
								on:click={() => takeMilestone(m.id)}
							>
								领 {m.title} +{m.coins} 星币 · +{m.candy} 星糖
							</button>
						{:else if m.claimed}
							<span class="codex-pill is-done" data-halo-rc-done={m.id}>✓ {m.title}</span>
						{:else}
							<span class="codex-pill">{m.title} {codex.unlocked}/{m.need}</span>
						{/if}
					{/each}
				</div>
				{#if claimNote}
					<p class="codex-note" role="status" data-halo-rc-claimed>{claimNote}</p>
				{/if}
				<ul class="album">
					{#each kinds as k (k.piece)}
						<li class:is-none={!k.made}><img src={artUrl(pieceArt(k.piece))} alt="" /><b>{k.made ? NAMES[k.piece] : '还没盖出过'}</b><small>{k.made ? `${k.made} 座` : ''}</small></li>
					{/each}
				</ul>
			</section>
		</div>
	{:else}
		<div class="play">
			<div class="side">
				<div class="nums"><span><small>分数</small><b>{run.score.toLocaleString('en-US')}</b></span><span><small>这局赚到</small><b>{run.coins.toLocaleString('en-US')}</b></span></div>
				{#if run.date}<p class="goal">{prize ? `盖出来了，得 ${prize} 星币。这张图还能接着下` : `今日目标：盖出${NAMES[goal.piece]}`}</p>{/if}
				<div class="hand">
					<div class="cur"><small>手里</small><img src={artUrl(pieceArt(run.cur))} alt="" /><b>{NAMES[run.cur]}</b></div>
					<button type="button" class="hold" aria-label="和小碟里的对调" on:click={trade}><small>小碟 · 对调</small>{#if run.hold}<img src={artUrl(pieceArt(run.hold))} alt={NAMES[run.hold]} />{:else}<em>空</em>{/if}</button>
				</div>
				{#if lastCheer}
					<p class="cheer" role="status" data-halo-rc-cheer>{lastCheer}</p>
				{/if}
				{#if bestMove}
					<p class="best-hint" data-halo-rc-best>
						推荐落子：可合出 {NAMES[bestMove.made]}{#if bestMove.chain >= 2}（{bestMove.chain} 连合）{/if}
					</p>
				{/if}
				<p class="tip" role="status">{tip}</p>
			</div>
			<div class="mid">
				<div class="board" bind:this={board} role="grid" aria-label="开荒的地">
					{#each shown as p, c}
						<button
							type="button"
							class:is-odd={(c + Math.floor(c / N)) % 2}
							class:is-lit={lit[c]}
							class:is-best={bestCell === c}
							class:is-slime={p === SLIME}
							class:is-target={p && (run.cur === HAMMER || OPEN[p])}
							aria-label={`第 ${Math.floor(c / N) + 1} 行第 ${(c % N) + 1} 列，${NAMES[p] || '空地'}${lit[c] ? (bestCell === c ? '，推荐落子可合出更高阶' : '，放这里能合成') : ''}`}
							on:click={() => tap(c)}
							on:keydown={(e) => arrows(e, c)}
						>{#if p}{#key p}<img src={artUrl(pieceArt(p))} alt="" draggable="false" />{/key}{/if}</button>
					{/each}
				</div>
			</div>
			<div class="tools">
				{#each tools as [id, name, art] (id)}
					{@const price = toolPrice(run, id)}
					<button type="button" class="g-btn is-small" disabled={coins < price || (id === 'undo' && !before)} on:click={() => use(id)}>{#if art}<img src={artUrl(art)} alt="" />{/if}{name}<small>{price}</small></button>
				{/each}
				<button type="button" class="g-btn is-small is-coral" on:click={() => (asking = true)}>收工</button>
			</div>
		</div>
		{#if run.over || asking}
			<div class="g-veil">
				<div class="g-sheet" role="dialog" aria-label="这一局">
					<h3>{run.over ? '放不下了' : '收工？'}</h3>
					<p>{run.score.toLocaleString('en-US')} 分{run.score > num($save, 'rc.best') ? '，新纪录' : ''}，赚到 {run.coins} 星币</p>
					{#if home}<img class="won" src={artUrl(pieceArt(home))} alt="" />{/if}
					<p>{home ? `${NAMES[home]}会搬去数字城区，回去就能摆。` : '这局没盖出房子，盖到小木屋就能带回城里。'}</p>
					<div class="g-acts">
						<button type="button" class="g-btn is-mint" on:click={() => finish(false)}>收下{home ? '，回去摆上' : ''}</button>
						<button type="button" class="g-btn" on:click={() => finish(true)}>收下，再来一局</button>
						{#if !run.over}<button type="button" class="g-btn" on:click={() => (asking = false)}>再玩会儿</button>
						{:else if before && coins >= toolPrice(run, 'undo')}<button type="button" class="g-btn" on:click={() => use('undo')}>退一步（{toolPrice(run, 'undo')}）</button>{/if}
					</div>
				</div>
			</div>
		{/if}
	{/if}
</div>

<style>
	.reclaim {
		display: flex;
		position: relative;
		flex: 1;
		flex-direction: column;
		min-height: 0;
		background: linear-gradient(180deg, #cdf3ff, #fff1d9);
	}
	.bar {
		display: flex;
		align-items: center;
		gap: 12px;
		padding: 8px 12px 0;
	}
	.bar b {
		font-size: 16px;
		font-weight: 900;
	}
	.menu {
		display: grid;
		flex: 1;
		grid-template-columns: repeat(auto-fit, minmax(min(100%, 320px), 1fr));
		align-content: start;
		gap: 12px;
		padding: 12px;
	}
	h3 {
		margin: 0;
		font-size: 16px;
		font-weight: 900;
	}
	p {
		margin: 4px 0 8px;
	}
	.chain {
		display: grid;
		grid-template-columns: repeat(9, minmax(0, 1fr));
		gap: 2px;
		margin-bottom: 12px;
	}
	.chain img {
		width: 100%;
		aspect-ratio: 1;
		object-fit: contain;
	}
	.row {
		display: flex;
		flex-wrap: wrap;
		gap: 10px;
	}
	.album {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: 8px;
		margin: 0;
		padding: 0;
		list-style: none;
		text-align: center;
	}
	.album li {
		display: grid;
		justify-items: center;
	}
	.album img {
		width: 64px;
		height: 64px;
		object-fit: contain;
	}
	.album .is-none img {
		filter: brightness(0) opacity(0.22);
	}
	.album b {
		font-size: 12.5px;
	}
	.play {
		display: grid;
		flex: 1;
		grid-template: 'side' auto 'mid' minmax(0, 1fr) 'tools' auto / minmax(0, 1fr);
		gap: 8px;
		min-height: 0;
		padding: 8px 12px 14px;
	}
	.side {
		display: grid;
		grid-area: side;
		grid-template-columns: minmax(0, 1fr) auto;
		gap: 4px 12px;
		align-items: center;
	}
	.nums {
		display: flex;
		gap: 16px;
	}
	.nums span {
		display: grid;
	}
	.nums b {
		font-size: 20px;
		font-variant-numeric: tabular-nums;
		line-height: 1.1;
	}
	.hand {
		display: flex;
		grid-row: span 2;
		grid-column: 2;
		gap: 8px;
	}
	.cur,
	.hold {
		display: grid;
		justify-items: center;
		align-content: center;
		width: 84px;
		min-height: 84px;
		padding: 4px;
		border: 3px solid var(--ink);
		border-radius: 16px;
		background: var(--paper);
		color: var(--ink);
		font: inherit;
	}
	.hold {
		background: #ffe9a8;
		cursor: pointer;
	}
	.cur img,
	.hold img {
		width: 46px;
		height: 46px;
		object-fit: contain;
	}
	.cur small,
	.hold small {
		font-size: 11px;
	}
	.cur b {
		font-size: 12px;
		line-height: 1.2;
	}
	.hold em {
		padding: 10px;
		color: var(--soft);
		font-style: normal;
	}
	.goal,
	.tip {
		grid-column: 1;
		margin: 0;
		font-size: 13px;
		font-weight: 700;
	}
	.tip {
		min-height: 1.5em;
		color: var(--soft);
	}
	.mid {
		display: grid;
		grid-area: mid;
		place-items: center;
		min-height: 0;
		container-type: size;
	}
	.board {
		display: grid;
		grid-template-columns: repeat(6, minmax(0, 1fr));
		width: min(100cqw, 100cqh, 620px);
		overflow: hidden;
		border: 4px solid var(--ink);
		border-radius: 20px;
		background: #93d86b;
	}
	.board button {
		display: grid;
		place-items: center;
		aspect-ratio: 1;
		min-width: 0;
		padding: 4%;
		border: 0;
		background: #a5e07c;
		cursor: pointer;
	}
	.board .is-odd {
		background: #93d86b;
	}
	.board .is-lit {
		background: #ffe98a;
	}
	.board .is-best {
		background: #ffd966;
		box-shadow: inset 0 0 0 3px #d97706;
	}
	.board .is-target {
		box-shadow: inset 0 0 0 3px var(--coral);
	}
	.codex {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
		margin-bottom: 10px;
	}
	.codex-tag {
		padding: 2px 8px;
		border-radius: 999px;
		background: #eef6ff;
		color: #1e40af;
		font-size: 12px;
		font-weight: 800;
	}
	.codex-pill {
		padding: 2px 8px;
		border-radius: 999px;
		background: rgba(15, 23, 42, 0.06);
		color: var(--soft);
		font-size: 11.5px;
		font-weight: 700;
	}
	.codex-pill.is-done {
		background: #dcfce7;
		color: #166534;
	}
	.codex-note {
		margin: 0 0 8px;
		color: #b45309;
		font-size: 12.5px;
		font-weight: 800;
	}
	.cheer,
	.best-hint {
		grid-column: 1;
		margin: 0;
		font-size: 12.5px;
		font-weight: 800;
	}
	.cheer {
		color: #b45309;
	}
	.best-hint {
		color: #1d4ed8;
	}
	.board button:focus-visible {
		outline: 4px solid var(--ink);
		outline-offset: -4px;
	}
	.board img {
		width: 100%;
		height: 100%;
		object-fit: contain;
		pointer-events: none;
	}
	.tools {
		display: flex;
		flex-wrap: wrap;
		grid-area: tools;
		justify-content: center;
		gap: 8px;
	}
	.tools .g-btn {
		padding: 3px 9px;
	}
	.tools small {
		font-weight: 700;
	}
	.won {
		display: block;
		height: 110px;
		margin: 0 auto;
		object-fit: contain;
	}
	@media (min-width: 760px) and (max-height: 760px), (min-width: 900px) {
		.play {
			grid-template: 'side mid' minmax(0, 1fr) 'tools mid' auto / 240px minmax(0, 1fr);
		}
		.side {
			display: flex;
			flex-direction: column;
			align-items: stretch;
			gap: 12px;
		}
		.tools {
			justify-content: start;
		}
	}
</style>
