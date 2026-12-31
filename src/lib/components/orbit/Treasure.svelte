<script lang="ts">
	import { onDestroy } from 'svelte';
	import {
		fallbackToOriginal,
		imageThumbUrl,
		type GalleryImage
	} from '$lib/utils/image-studio-storage';
	import { shuffle, cropFocus, streakOn } from './orbit';

	export let images: GalleryImage[] = [];
	export let owner: string | undefined;

	const modes = [
		{ id: 0, label: '局部猜图', tip: '观察局部细节选出原图，每次答错视野会略微放宽' },
		{ id: 1, label: '九宫格', tip: '依次点两块交换位置，将图库原画完整拼回' },
		{ id: 2, label: '记忆翻牌', tip: '翻开两张相同的图库作品，找齐所有配对' },
		{ id: 3, label: '猜提示词', tip: '根据画面猜出原本生成这张图的提示词' }
	];

	const pool = [...new Map(images.filter((i) => i.url).map((i) => [i.url, i])).values()];
	const prompts = [
		...new Map(pool.filter((i) => i.prompt?.trim()).map((i) => [i.prompt.trim(), i])).values()
	];

	const todayKey = new Date().toLocaleDateString('sv-SE');
	const storeKey = `treasure.${owner}.${todayKey}`;
	const streakKey = `treasure.streak.${owner}`;
	// Today's questions as dealt first: which pictures the gallery has loaded by now, or is
	// filtered to, must not change them.
	const dealsKey = `treasure.deals.${owner}`;
	const DEALS_MAX_CHARS = 100_000; // pictures kept as data: URLs would fill the storage

	type Card = Pick<GalleryImage, 'id' | 'url' | 'prompt'>;
	type Deal = { choices: Card[]; target: number; tiles: number[]; focus: { x: number; y: number } };
	let deals: Record<number, Deal> = {};

	let mode = 0;
	let isDaily = true;
	let tiles: number[] = [];
	let choices: Card[] = [];
	let target: Card;
	let first = -1;
	let second = -1;
	let matched: number[] = [];
	let misses = 0;
	let moves = 0;
	let seconds = 0;
	let result = '';
	let hint = '';
	let wins: number[] = [];
	let streakDays = 0;
	let broken = false;
	let showRef = false;
	let copied = false;
	let focus = { x: 50, y: 50 };

	let waitTimer: ReturnType<typeof setTimeout> | undefined;
	let clockTimer: ReturnType<typeof setInterval> | undefined;

	function stopClock() {
		clearInterval(clockTimer);
		clockTimer = undefined;
	}

	onDestroy(() => {
		clearTimeout(waitTimer);
		stopClock();
	});

	function read<T>(key: string): T | null {
		try {
			return JSON.parse(localStorage.getItem(key) || 'null') as T | null;
		} catch {
			return null;
		}
	}

	const savedWins = read<number[]>(storeKey);
	if (Array.isArray(savedWins)) wins = savedWins;
	streakDays = streakOn(todayKey, read(streakKey));
	const savedDeals = read<{ day?: string; deals?: Record<number, Deal> }>(dealsKey);
	if (savedDeals?.day === todayKey && savedDeals.deals) deals = savedDeals.deals;

	function saveDeals() {
		try {
			const text = JSON.stringify({ day: todayKey, deals });
			if (text.length <= DEALS_MAX_CHARS) localStorage.setItem(dealsKey, text);
		} catch {
			// Full storage: the questions stay the same until the game is closed.
		}
	}

	function recordDailyStreak() {
		const raw = read<{ last?: string }>(streakKey);
		streakDays = streakOn(todayKey, raw) + (raw?.last === todayKey ? 0 : 1);
		try {
			localStorage.setItem(streakKey, JSON.stringify({ last: todayKey, count: streakDays }));
		} catch {
			// Ignore storage quota errors
		}
	}

	/** A picture that cannot be had: the thumbnail gives way to the original first. A question
	 * that lost its picture is dealt anew the next time. */
	function imageFailed(event: Event, original: string) {
		if ((event.currentTarget as HTMLImageElement).getAttribute('src') !== original) {
			fallbackToOriginal(event, original);
			return;
		}
		broken = true;
		if (isDaily && deals[mode]) {
			delete deals[mode];
			saveDeals();
		}
	}

	function newDeal(m: number, dayHash: number, daily: boolean): Deal {
		let seed = Math.abs(Math.sin(dayHash) * 10000) % 1;
		const rand = daily ? () => (seed = (seed * 9301 + 49297) % 1) : Math.random;
		const picked = shuffle(m === 3 ? prompts : pool, rand)
			.slice(0, wanted(m))
			.map(({ id, url, prompt }) => ({ id, url, prompt }));
		const answer = Math.floor(rand() * picked.length);
		const ids = m === 1 ? Array.from({ length: 9 }, (_, i) => i) : picked.map((_, i) => i);
		let order = shuffle(m === 2 ? [...ids, ...ids] : ids, rand);
		if (m === 1 && order.every((v, i) => v === i)) order = [...order.slice(1), order[0]];
		return {
			choices: picked,
			target: answer,
			tiles: order,
			focus: cropFocus(daily ? dayHash : Math.random() * 9999)
		};
	}

	/** Pictures a round of this mode takes when the gallery has enough. */
	const wanted = (m: number) => (m === 1 ? 1 : m === 2 ? 6 : 4);

	function deal(m: number, daily = false) {
		clearTimeout(waitTimer);
		stopClock();
		isDaily = daily;
		mode = m;
		moves = 0;
		misses = 0;
		seconds = 0;
		first = -1;
		second = -1;
		matched = [];
		broken = false;
		showRef = false;
		copied = false;
		result = '';
		hint = '';

		const dayHash = Array.from(todayKey).reduce((acc, ch) => acc * 31 + ch.charCodeAt(0), m + 7);
		let round = daily ? deals[m] : undefined;
		if (!round) {
			round = newDeal(m, dayHash, daily);
			// A gallery with too few pictures yet gets its full question once it has them.
			if (daily && round.choices.length === wanted(m)) {
				deals[m] = round;
				saveDeals();
			}
		}
		({ choices, tiles, focus } = round);
		target = choices[round.target];

		if (choices.length >= (m === 1 ? 1 : 2)) {
			clockTimer = setInterval(() => {
				if (!result) seconds++;
			}, 1000);
		}
	}

	function win() {
		stopClock();
		result = `${isDaily ? '寻宝成功' : '加赛通关'} · ${moves} 步 · ${formatClock(seconds)}`;
		hint = '';
		// Only today's question earns the seal and the streak.
		if (!isDaily || wins.includes(mode)) return;
		wins = [...wins, mode];
		recordDailyStreak();
		try {
			localStorage.setItem(storeKey, JSON.stringify(wins));
		} catch {
			hint = '今日印章仅本次有效';
		}
	}

	function pick(i: number) {
		if (second >= 0 || result || matched.includes(i)) return;
		if (mode === 0 || mode === 3) {
			moves++;
			if (choices[i] === target) {
				win();
			} else {
				misses++;
				hint = mode === 0 ? '线索略有偏差，已为你略微放宽视野' : '不是这段提示词，再对照细节看看';
				matched = [...matched, i];
			}
			return;
		}
		if (first === i) {
			first = -1;
			return;
		}
		if (first < 0) {
			first = i;
			return;
		}
		moves++;
		if (mode === 1) {
			const next = tiles.slice();
			[next[first], next[i]] = [next[i], next[first]];
			tiles = next;
			first = -1;
			if (tiles.every((v, j) => v === j)) win();
		} else if (tiles[first] === tiles[i]) {
			matched = [...matched, first, i];
			first = -1;
			if (matched.length === tiles.length) win();
		} else {
			second = i;
			waitTimer = setTimeout(() => {
				first = -1;
				second = -1;
			}, 750);
		}
	}

	async function copyPrompt() {
		if (!target?.prompt) return;
		try {
			await navigator.clipboard.writeText(target.prompt);
			copied = true;
			setTimeout(() => (copied = false), 1800);
		} catch {
			copied = false;
		}
	}

	function formatClock(s: number): string {
		const m = Math.floor(s / 60);
		const r = s % 60;
		return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
	}

	$: zoomScale = result ? 1 : Math.max(1.75, 3.4 - misses * 0.75);
	$: solvedPieces = mode === 1 ? tiles.filter((v, idx) => v === idx).length : 0;
	$: enoughImages = choices.length >= (mode === 1 ? 1 : 2);

	deal(0, true);
</script>

<div class="tr-head">
	<div class="tr-seals">
		<span class="orbit-pill">
			<strong>今日印章 {wins.length}/4</strong>
			{#if streakDays > 0}<em>· 连胜 {streakDays} 天</em>{/if}
		</span>
		<small>使用当前已载入的 {pool.length} 张图库作品</small>
	</div>
	{#if enoughImages}
		<div class="tr-stats">
			<span>{moves} 步</span>
			<span>{formatClock(seconds)}</span>
			{#if mode === 1}<span>已归位 {solvedPieces}/9</span>{/if}
		</div>
	{/if}
</div>

<nav class="tr-tabs" aria-label="图库寻宝玩法">
	{#each modes as m}
		<button
			type="button"
			class="tr-tab"
			aria-pressed={mode === m.id}
			on:click={() => deal(m.id, true)}
		>
			<span>{m.label}</span>
			{#if wins.includes(m.id)}
				<svg class="seal-star" viewBox="0 0 16 16" aria-label="今日已通关">
					<path d="M8 1.5l1.9 4 4.4.6-3.2 3.1.8 4.3L8 11.4 4.1 13.5l.8-4.3L1.7 6.1l4.4-.6Z" fill="currentColor" />
				</svg>
			{/if}
		</button>
	{/each}
</nav>

{#if !enoughImages}
	<div class="orbit-card tr-empty">
		<p>
			当前图集至少需要{mode === 1
				? ' 1 张图片'
				: mode === 3
					? ' 2 段不同提示词的图片'
					: ' 2 张不同图片'}才能开局。
		</p>
		<small>可先清除图库搜索筛选，或在图库页向下滚动载入更多历史作品后再打开寻宝。</small>
	</div>
{:else}
	<p class="tr-tip">
		<span>{modes[mode].tip}</span>
		<span class="tr-badge">{isDaily ? '今日固定题' : '随机加赛'}</span>
	</p>

	{#if broken}
		<p class="tr-warn" role="alert">部分图片加载受阻，可点击下方「换一局」重新抽题。</p>
	{/if}

	{#if mode === 1}
		<div class="puzzle-wrap">
			<div class="tiles" class:is-solved={!!result}>
				{#each tiles as id, i}
					<button
						type="button"
						class="tile-btn"
						class:is-right={!result && id === i}
						aria-label={`第 ${i + 1} 格`}
						aria-pressed={first === i}
						disabled={!!result}
						on:click={() => pick(i)}
					>
						<img
							class="piece"
							style:left={`${-(id % 3) * 100}%`}
							style:top={`${-Math.floor(id / 3) * 100}%`}
							src={target.url}
							alt=""
							on:error={(e) => imageFailed(e, target.url)}
						/>
						{#if !result && id === i}<i class="piece-ok" aria-hidden="true"></i>{/if}
					</button>
				{/each}
			</div>
			<div class="puzzle-side">
				<button
					type="button"
					class="tr-ghost-btn"
					aria-expanded={showRef}
					on:click={() => (showRef = !showRef)}
				>
					{showRef ? '收起参考原图' : '查看参考原图'}
				</button>
				{#if showRef}
					<div class="ref-box">
						<img src={target.url} alt="参考原图" />
					</div>
				{/if}
			</div>
		</div>
	{:else if mode === 2}
		<div class="tiles pairs" style:--cols={choices.length <= 4 ? choices.length : 4}>
			{#each tiles as id, i}
				{@const flipped = matched.includes(i) || first === i || second === i}
				<button
					type="button"
					class="card-btn"
					class:is-flipped={flipped}
					class:is-matched={matched.includes(i)}
					aria-label={`第 ${i + 1} 张牌`}
					aria-pressed={flipped}
					disabled={!!result || matched.includes(i) || second >= 0}
					on:click={() => pick(i)}
				>
					<span class="card-inner">
						<span class="card-face card-back" aria-hidden="true">
							<svg viewBox="0 0 32 32">
								<path
									d="M16 5l2.5 8.5L27 16l-8.5 2.5L16 27l-2.5-8.5L5 16l8.5-2.5Z"
									fill="none"
									stroke="currentColor"
									stroke-width="1.4"
								/>
							</svg>
						</span>
						<span class="card-face card-front">
							<img
								src={imageThumbUrl(choices[id].url)}
								alt="翻开的作品"
								on:error={(e) => imageFailed(e, choices[id].url)}
							/>
						</span>
					</span>
				</button>
			{/each}
		</div>
	{:else}
		<div class="guess-layout">
			<div class="crop-frame">
				<img
					src={target.url}
					alt="题图"
					style:transform={mode === 0 ? `scale(${zoomScale})` : 'scale(1)'}
					style:transform-origin={`${focus.x}% ${focus.y}%`}
					on:error={(e) => imageFailed(e, target.url)}
				/>
				{#if mode === 0 && !result}
					<span class="zoom-tag">{zoomScale.toFixed(1)}× 局部</span>
				{/if}
			</div>

			<div class="choices" class:words={mode === 3}>
				{#each choices as c, i}
					{@const isWrong = matched.includes(i)}
					{@const isAnswer = !!result && target === c}
					<button
						type="button"
						class="choice-btn"
						class:is-wrong={isWrong}
						class:is-answer={isAnswer}
						disabled={!!result || isWrong}
						aria-pressed={isAnswer}
						on:click={() => pick(i)}
					>
						{#if mode === 0}
							<img
								src={imageThumbUrl(c.url)}
								alt={`选项 ${i + 1}`}
								on:error={(e) => imageFailed(e, c.url)}
							/>
						{:else}
							<span class="choice-key">{String.fromCharCode(65 + i)}</span>
							<span class="choice-text">{c.prompt}</span>
						{/if}
					</button>
				{/each}
			</div>
		</div>

		{#if result && target?.prompt}
			<div class="orbit-card reveal-prompt">
				<div class="reveal-head">
					<span>原图提示词</span>
					<button type="button" class="tr-ghost-btn is-sm" on:click={copyPrompt}>
						{copied ? '已复制' : '复制提示词'}
					</button>
				</div>
				<p>{target.prompt}</p>
			</div>
		{/if}
	{/if}
{/if}

<div class="tr-footer">
	<div class="tr-actions">
		<button type="button" class="tr-action-btn" on:click={() => deal(mode, false)}>换一局</button>
		{#if !isDaily}
			<button type="button" class="tr-ghost-btn" on:click={() => deal(mode, true)}>回到今日题</button>
		{/if}
	</div>
	<strong class="tr-feedback" class:is-win={!!result} aria-live="polite">{result || hint}</strong>
</div>

<style>
	.tr-head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 8px 12px;
		margin-bottom: 10px;
	}
	.tr-seals {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
	}
	.tr-stats {
		display: inline-flex;
		gap: 10px;
		padding: 4px 10px;
		border-radius: 999px;
		background: rgba(30, 41, 59, 0.58);
		border: 1px solid rgba(148, 163, 184, 0.14);
		font-size: 12px;
		color: #cbd5e1;
		font-variant-numeric: tabular-nums;
	}
	.tr-tabs {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 6px;
		margin-bottom: 12px;
	}
	@media (min-width: 520px) {
		.tr-tabs {
			grid-template-columns: repeat(4, minmax(0, 1fr));
		}
	}
	.tr-tab {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 5px;
		min-height: 40px;
		padding: 0 10px;
		border: 1px solid rgba(148, 163, 184, 0.16);
		border-radius: 12px;
		background: rgba(30, 41, 59, 0.48);
		color: #cbd5e1;
		font-size: 13px;
		font-weight: 560;
		cursor: pointer;
		transition: border-color 0.15s ease, background-color 0.15s ease, color 0.15s ease;
	}
	.tr-tab[aria-pressed='true'] {
		border-color: rgba(56, 189, 248, 0.55);
		background: rgba(56, 189, 248, 0.18);
		color: #e0f2fe;
	}
	.seal-star {
		width: 13px;
		height: 13px;
		color: #fde047;
	}
	.tr-tip {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		margin: 0 0 12px;
		font-size: 13px;
		color: #cbd5e1;
	}
	.tr-badge {
		padding: 2px 8px;
		border-radius: 999px;
		background: rgba(148, 163, 184, 0.14);
		color: #94a3b8;
		font-size: 11px;
	}
	.tr-empty {
		text-align: center;
		padding: 24px 16px;
		margin: 8px 0;
	}
	.tr-empty p {
		margin: 0 0 6px;
		color: #f1f5f9;
	}
	.tr-warn {
		margin: 0 0 10px;
		padding: 8px 12px;
		border-radius: 11px;
		background: rgba(127, 29, 29, 0.3);
		border: 1px solid rgba(248, 113, 113, 0.35);
		color: #fecaca;
		font-size: 12.5px;
	}
	.puzzle-wrap {
		display: grid;
		gap: 12px;
		justify-items: center;
	}
	.tiles {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: 4px;
		width: min(100%, 400px);
		margin: 0 auto;
		transition: gap 0.25s ease;
	}
	.tiles.is-solved {
		gap: 0;
		border-radius: 16px;
		overflow: hidden;
		box-shadow: 0 0 0 2px rgba(52, 211, 153, 0.7);
	}
	.tiles.pairs {
		grid-template-columns: repeat(var(--cols, 4), minmax(0, 1fr));
		gap: 8px;
		width: min(100%, 520px);
	}
	.tile-btn {
		position: relative;
		overflow: hidden;
		padding: 0;
		border: 1px solid rgba(148, 163, 184, 0.2);
		border-radius: 10px;
		background: #0f172a;
		aspect-ratio: 1;
		cursor: pointer;
	}
	.tiles.is-solved .tile-btn {
		border-radius: 0;
		border-color: transparent;
	}
	.tile-btn[aria-pressed='true'] {
		outline: 2.5px solid #38bdf8;
		outline-offset: -2px;
		z-index: 2;
		transform: scale(0.96);
	}
	.piece-ok {
		position: absolute;
		top: 5px;
		right: 5px;
		width: 7px;
		height: 7px;
		border-radius: 50%;
		background: #34d399;
		box-shadow: 0 0 6px rgba(16, 185, 129, 0.85);
	}
	img {
		width: 100%;
		height: 100%;
		object-fit: cover;
		display: block;
	}
	img.piece {
		position: absolute;
		max-width: none;
		width: 300%;
		height: 300%;
	}
	.puzzle-side {
		display: grid;
		justify-items: center;
		gap: 8px;
	}
	.ref-box {
		width: min(220px, 65vw);
		aspect-ratio: 1;
		overflow: hidden;
		border-radius: 14px;
		border: 1px solid rgba(148, 163, 184, 0.2);
	}
	.card-btn {
		position: relative;
		padding: 0;
		border: 0;
		background: transparent;
		aspect-ratio: 1;
		perspective: 700px;
		cursor: pointer;
	}
	.card-inner {
		position: relative;
		display: block;
		width: 100%;
		height: 100%;
		transform-style: preserve-3d;
		transition: transform 0.34s cubic-bezier(0.23, 1, 0.32, 1);
	}
	.card-btn.is-flipped .card-inner {
		transform: rotateY(180deg);
	}
	.card-face {
		position: absolute;
		inset: 0;
		border-radius: 13px;
		overflow: hidden;
		backface-visibility: hidden;
		-webkit-backface-visibility: hidden;
		border: 1px solid rgba(148, 163, 184, 0.2);
	}
	.card-back {
		display: grid;
		place-items: center;
		background: linear-gradient(145deg, #172542, #0f172a);
		color: #64748b;
	}
	.card-back svg {
		width: 28px;
		height: 28px;
	}
	.card-front {
		transform: rotateY(180deg);
		background: #0f172a;
	}
	.card-btn.is-matched .card-front {
		border-color: rgba(52, 211, 153, 0.75);
		box-shadow: 0 0 0 1px rgba(52, 211, 153, 0.35);
	}
	.guess-layout {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 14px;
		align-items: start;
	}
	@media (min-width: 600px) {
		.guess-layout {
			grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
		}
	}
	.crop-frame {
		position: relative;
		width: 100%;
		max-width: 340px;
		aspect-ratio: 1;
		margin: 0 auto;
		overflow: hidden;
		border-radius: 16px;
		border: 1px solid rgba(148, 163, 184, 0.2);
		background: #0f172a;
	}
	.crop-frame img {
		transition: transform 0.35s cubic-bezier(0.23, 1, 0.32, 1);
	}
	.zoom-tag {
		position: absolute;
		right: 10px;
		bottom: 10px;
		padding: 3px 9px;
		border-radius: 999px;
		background: rgba(15, 23, 42, 0.78);
		border: 1px solid rgba(148, 163, 184, 0.22);
		color: #e2e8f0;
		font-size: 11px;
		font-variant-numeric: tabular-nums;
	}
	.choices {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 8px;
		width: 100%;
		max-width: 340px;
		margin: 0 auto;
	}
	.choices.words {
		grid-template-columns: minmax(0, 1fr);
		max-width: 100%;
	}
	.choice-btn {
		position: relative;
		overflow: hidden;
		padding: 0;
		border: 1.5px solid rgba(148, 163, 184, 0.2);
		border-radius: 13px;
		background: rgba(30, 41, 59, 0.5);
		color: #e2e8f0;
		aspect-ratio: 1;
		cursor: pointer;
		transition: border-color 0.15s ease, opacity 0.15s ease, transform 0.12s ease;
	}
	.choices.words .choice-btn {
		aspect-ratio: auto;
		display: flex;
		align-items: flex-start;
		gap: 10px;
		padding: 10px 12px;
		text-align: left;
		min-height: 52px;
	}
	.choice-key {
		flex: none;
		display: inline-grid;
		place-items: center;
		width: 22px;
		height: 22px;
		margin-top: 1px;
		border-radius: 7px;
		background: rgba(148, 163, 184, 0.16);
		color: #cbd5e1;
		font-size: 11.5px;
		font-weight: 650;
	}
	.choice-text {
		font-size: 12.5px;
		line-height: 1.5;
		display: -webkit-box;
		-webkit-line-clamp: 4;
		line-clamp: 4;
		-webkit-box-orient: vertical;
		overflow: hidden;
		overflow-wrap: anywhere;
	}
	.choice-btn.is-wrong {
		border-color: rgba(248, 113, 113, 0.55);
		opacity: 0.42;
	}
	.choice-btn.is-answer {
		border-color: #34d399;
		box-shadow: 0 0 0 2px rgba(52, 211, 153, 0.35);
	}
	.reveal-prompt {
		margin-top: 12px;
		display: grid;
		gap: 6px;
	}
	.reveal-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		font-size: 12px;
		color: #94a3b8;
	}
	.reveal-prompt p {
		margin: 0;
		font-size: 12.5px;
		line-height: 1.6;
		color: #e2e8f0;
		max-height: 120px;
		overflow: auto;
		overflow-wrap: anywhere;
	}
	.tr-footer {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		margin-top: 14px;
		padding-top: 12px;
		border-top: 1px solid rgba(148, 163, 184, 0.12);
	}
	.tr-actions {
		display: flex;
		gap: 8px;
	}
	.tr-action-btn,
	.tr-ghost-btn {
		min-height: 38px;
		padding: 0 14px;
		border-radius: 11px;
		font-size: 13px;
		font-weight: 580;
		cursor: pointer;
	}
	.tr-action-btn {
		border: 1px solid rgba(56, 189, 248, 0.4);
		background: rgba(56, 189, 248, 0.16);
		color: #e0f2fe;
	}
	.tr-ghost-btn {
		border: 1px solid rgba(148, 163, 184, 0.2);
		background: rgba(30, 41, 59, 0.45);
		color: #cbd5e1;
	}
	.tr-ghost-btn.is-sm {
		min-height: 28px;
		padding: 0 10px;
		font-size: 11.5px;
	}
	.tr-feedback {
		font-size: 13px;
		color: #cbd5e1;
		font-variant-numeric: tabular-nums;
	}
	.tr-feedback.is-win {
		color: #6ee7b7;
	}
	@media (prefers-reduced-motion: reduce) {
		.card-inner,
		.crop-frame img,
		.tiles {
			transition: none;
		}
	}
</style>
