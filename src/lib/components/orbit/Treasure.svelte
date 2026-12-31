<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import {
		getOrbitState,
		saveOrbitState,
		type OrbitTreasureBest,
		type OrbitTreasureState
	} from '$lib/apis/hermes';
	import {
		fallbackToOriginal,
		imageThumbUrl,
		type GalleryImage
	} from '$lib/utils/image-studio-storage';
	import {
		cropFocus,
		emptyOrbitState,
		isBetterRecord,
		localDayKey,
		mergeOrbitState,
		shuffle,
		streakOn
	} from './orbit';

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

	const dayStoreKey = (day: string) => `treasure.${owner}.${day}`;
	const streakKey = `treasure.streak.${owner}`;
	const metaKeyV2 = `treasure.v2.${owner}.meta`;
	// Today's questions as dealt first: which pictures the gallery has loaded by now, or is
	// filtered to, must not change them.
	const dealsKey = `treasure.deals.${owner}`;
	const DEALS_MAX_CHARS = 100_000; // pictures kept as data: URLs would fill the storage

	type Card = Pick<GalleryImage, 'id' | 'url' | 'prompt'>;
	type Deal = { choices: Card[]; target: number; tiles: number[]; focus: { x: number; y: number } };
	let deals: Record<number, Deal> = {};

	let activeDay = localDayKey();
	let treasureState: OrbitTreasureState = emptyOrbitState().treasure;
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
	let newRecord = false;
	let summaryOpen = true;
	let wins: number[] = [];
	let streakDays = 0;
	let broken = false;
	let showRef = false;
	let copied = false;
	let focus = { x: 50, y: 50 };

	let waitTimer: ReturnType<typeof setTimeout> | undefined;
	let clockTimer: ReturnType<typeof setInterval> | undefined;
	let dayTimer: ReturnType<typeof setInterval> | undefined;

	function stopClock() {
		clearInterval(clockTimer);
		clockTimer = undefined;
	}

	onDestroy(() => {
		clearTimeout(waitTimer);
		stopClock();
		clearInterval(dayTimer);
	});

	function read<T>(key: string): T | null {
		try {
			return JSON.parse(localStorage.getItem(key) || 'null') as T | null;
		} catch {
			return null;
		}
	}

	function loadLocalTreasure(day: string): OrbitTreasureState {
		let state = emptyOrbitState().treasure;
		const savedMeta = read<Partial<OrbitTreasureState>>(metaKeyV2);
		if (savedMeta && typeof savedMeta === 'object') {
			state = mergeOrbitState({ treasure: state }, { treasure: savedMeta as OrbitTreasureState }).treasure;
		}
		const legacyWins = read<number[]>(dayStoreKey(day));
		if (Array.isArray(legacyWins) && legacyWins.length) {
			state = mergeOrbitState(
				{ treasure: state },
				{ treasure: { ...emptyOrbitState().treasure, days: { [day]: legacyWins } } }
			).treasure;
		}
		const legacyStreak = read<{ last?: string; count?: number }>(streakKey);
		if (legacyStreak && typeof legacyStreak.last === 'string' && typeof legacyStreak.count === 'number') {
			state = mergeOrbitState(
				{ treasure: state },
				{
					treasure: {
						...emptyOrbitState().treasure,
						streak: { last: legacyStreak.last, count: legacyStreak.count }
					}
				}
			).treasure;
		}
		return state;
	}

	function applyTreasureState(state: OrbitTreasureState) {
		treasureState = state;
		wins = [...(state.days[activeDay] || [])];
		streakDays = streakOn(activeDay, state.streak);
	}

	function saveLocalTreasure(state: OrbitTreasureState) {
		try {
			localStorage.setItem(metaKeyV2, JSON.stringify(state));
			const todayWins = state.days[activeDay] || [];
			if (todayWins.length) localStorage.setItem(dayStoreKey(activeDay), JSON.stringify(todayWins));
			if (state.streak.last && state.streak.count > 0) {
				localStorage.setItem(streakKey, JSON.stringify(state.streak));
			}
		} catch {
			hint = '今日印章仅本次有效';
		}
	}

	function pushTreasureToServer(state: OrbitTreasureState) {
		const token = localStorage.token;
		if (!token || typeof saveOrbitState !== 'function') return;
		saveOrbitState(token, { treasure: state })
			.then((remote) => {
				const merged = mergeOrbitState({ treasure: treasureState }, { treasure: remote.treasure }).treasure;
				applyTreasureState(merged);
				saveLocalTreasure(merged);
			})
			.catch(() => {
				// Offline: localStorage already has the latest state.
			});
	}

	function loadDealsFor(day: string) {
		const savedDeals = read<{ day?: string; deals?: Record<number, Deal> }>(dealsKey);
		deals = savedDeals?.day === day && savedDeals.deals ? savedDeals.deals : {};
	}

	/** Keep day-bound progress aligned if the dialog stays open across midnight. */
	function syncDayIfNeeded(): boolean {
		const nowDay = localDayKey();
		if (nowDay === activeDay) return false;
		activeDay = nowDay;
		const local = loadLocalTreasure(activeDay);
		const merged = mergeOrbitState({ treasure: treasureState }, { treasure: local }).treasure;
		applyTreasureState(merged);
		loadDealsFor(activeDay);
		return true;
	}

	applyTreasureState(loadLocalTreasure(activeDay));
	loadDealsFor(activeDay);

	onMount(() => {
		dayTimer = setInterval(() => {
			syncDayIfNeeded();
		}, 30_000);

		const token = localStorage.token;
		if (!token || typeof getOrbitState !== 'function') return;
		getOrbitState(token)
			.then((remote) => {
				syncDayIfNeeded();
				const before = treasureState;
				const merged = mergeOrbitState({ treasure: remote.treasure }, { treasure: before }).treasure;
				applyTreasureState(merged);
				saveLocalTreasure(merged);
				if (JSON.stringify(remote.treasure) !== JSON.stringify(merged)) {
					pushTreasureToServer(merged);
				}
			})
			.catch(() => {
				// Offline fallback stays active.
			});
	});

	function saveDeals() {
		try {
			const text = JSON.stringify({ day: activeDay, deals });
			if (text.length <= DEALS_MAX_CHARS) localStorage.setItem(dealsKey, text);
		} catch {
			// Full storage: the questions stay the same until the game is closed.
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
		syncDayIfNeeded();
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
		newRecord = false;

		const dayHash = Array.from(activeDay).reduce((acc, ch) => acc * 31 + ch.charCodeAt(0), m + 7);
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
		syncDayIfNeeded();

		const candidate: OrbitTreasureBest = { moves: Math.max(1, moves), seconds };
		const modeKey = String(mode);
		const prevBest = treasureState.best[modeKey];
		newRecord = isBetterRecord(candidate, prevBest);
		const nextBest = newRecord
			? { ...treasureState.best, [modeKey]: candidate }
			: treasureState.best;

		result = `${isDaily ? '寻宝成功' : '加赛通关'} · ${moves} 步 · ${formatClock(seconds)}`;
		hint = '';

		let nextDays = treasureState.days;
		let nextStreak = treasureState.streak;
		let nextClears = treasureState.clears;
		let changed = newRecord;

		// Only today's question earns the seal and the streak.
		if (isDaily && !wins.includes(mode)) {
			const nextWins = [...wins, mode].sort((a, b) => a - b);
			nextDays = { ...treasureState.days, [activeDay]: nextWins };
			const nextCount =
				streakOn(activeDay, treasureState.streak) + (treasureState.streak.last === activeDay ? 0 : 1);
			nextStreak = { last: activeDay, count: nextCount };
			if (nextWins.length === 4 && wins.length < 4) {
				nextClears = Math.max(treasureState.clears + 1, 1);
				summaryOpen = true;
			}
			changed = true;
		}

		if (changed) {
			const nextState: OrbitTreasureState = {
				days: nextDays,
				streak: nextStreak,
				best: nextBest,
				clears: nextClears
			};
			applyTreasureState(nextState);
			saveLocalTreasure(nextState);
			pushTreasureToServer(nextState);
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
	$: currentBest = treasureState.best[String(mode)];

	deal(0, true);
</script>

<svelte:window on:focus={() => syncDayIfNeeded()} />

<div class="tr-head">
	<div class="tr-seals">
		<span class="orbit-pill" class:is-gold={wins.length === 4}>
			<span class="seal-sockets" aria-hidden="true">
				{#each modes as m}
					<i class:is-lit={wins.includes(m.id)}></i>
				{/each}
			</span>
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
			{#if currentBest}
				<span class="tr-best">最佳 {currentBest.moves} 步 · {formatClock(currentBest.seconds)}</span>
			{/if}
		</div>
	{/if}
</div>

{#if wins.length === 4}
	<div class="orbit-card clear-card">
		<div class="clear-head">
			<div>
				<strong>✦ 今日寻宝全通</strong>
				<small>
					4/4 印章已集齐
					{#if streakDays > 0} · 连胜 {streakDays} 天{/if}
					{#if treasureState.clears > 0} · 累计全通 {treasureState.clears} 天{/if}
				</small>
			</div>
			<button
				type="button"
				class="tr-ghost-btn is-sm"
				aria-expanded={summaryOpen}
				on:click={() => (summaryOpen = !summaryOpen)}
			>
				{summaryOpen ? '收起战绩' : '查看战绩'}
			</button>
		</div>
		{#if summaryOpen}
			<div class="clear-grid">
				{#each modes as m}
					{@const b = treasureState.best[String(m.id)]}
					<div class="clear-tile">
						<span>{m.label}</span>
						<b>{b ? `${b.moves} 步 · ${formatClock(b.seconds)}` : '今日已通'}</b>
					</div>
				{/each}
			</div>
		{/if}
	</div>
{/if}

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
							<img
								src="/static/orbit/treasure-card-back.webp"
								alt=""
								decoding="async"
								draggable="false"
							/>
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
			<div class="crop-frame" class:is-solved={!!result}>
				<img
					src={target.url}
					alt="题图"
					style:transform={mode === 0 ? `scale(${zoomScale})` : 'scale(1)'}
					style:transform-origin={`${focus.x}% ${focus.y}%`}
					on:error={(e) => imageFailed(e, target.url)}
				/>
				{#if mode === 0 && !result}
					<div class="scan-reticle" aria-hidden="true">
						<i class="tl"></i><i class="tr"></i><i class="bl"></i><i class="br"></i>
					</div>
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
	<div class="tr-feedback-wrap">
		{#if newRecord && result}<span class="record-pill">新纪录</span>{/if}
		<strong class="tr-feedback" class:is-win={!!result} aria-live="polite">{result || hint}</strong>
	</div>
</div>

<style>
	.tr-head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 8px 12px;
		margin-bottom: 11px;
	}
	.tr-seals {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 9px;
	}
	.seal-sockets {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		margin-right: 3px;
	}
	.seal-sockets i {
		width: 7px;
		height: 7px;
		border-radius: 50%;
		border: 1px solid rgba(148, 163, 184, 0.45);
		background: rgba(15, 23, 42, 0.8);
	}
	.seal-sockets i.is-lit {
		border-color: #fef08a;
		background: #fde047;
		box-shadow: 0 0 8px rgba(253, 224, 71, 0.9);
	}
	.tr-stats {
		display: inline-flex;
		flex-wrap: wrap;
		gap: 6px 10px;
		padding: 5px 11px;
		border-radius: 999px;
		background: rgba(10, 17, 36, 0.78);
		border: 1px solid rgba(125, 211, 252, 0.2);
		font-size: 12px;
		color: #e0f2fe;
		font-variant-numeric: tabular-nums;
	}
	.tr-best {
		color: #fde68a;
	}
	.clear-card {
		display: grid;
		gap: 10px;
		margin-bottom: 12px;
		border-color: rgba(251, 191, 36, 0.46);
		background:
			radial-gradient(circle at 10% 0%, rgba(251, 191, 36, 0.2), transparent 56%),
			linear-gradient(155deg, rgba(36, 28, 16, 0.74), rgba(14, 18, 34, 0.88));
		box-shadow: 0 12px 28px -16px rgba(251, 191, 36, 0.55);
	}
	.clear-head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
	}
	.clear-head strong {
		display: block;
		font-size: 14px;
		color: #fef08a;
	}
	.clear-grid {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 7px;
	}
	@media (min-width: 600px) {
		.clear-grid {
			grid-template-columns: repeat(4, minmax(0, 1fr));
		}
	}
	.clear-tile {
		padding: 7px 10px;
		border-radius: 11px;
		border: 1px solid rgba(251, 191, 36, 0.22);
		background: rgba(8, 14, 28, 0.65);
		display: grid;
		gap: 2px;
	}
	.clear-tile span {
		font-size: 11px;
		color: #94a3b8;
	}
	.clear-tile b {
		font-size: 12px;
		color: #f8fafc;
		font-variant-numeric: tabular-nums;
	}
	.tr-tabs {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 7px;
		margin-bottom: 13px;
	}
	@media (min-width: 520px) {
		.tr-tabs {
			grid-template-columns: repeat(4, minmax(0, 1fr));
		}
	}
	.tr-tab {
		position: relative;
		overflow: hidden;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 5px;
		min-height: 41px;
		padding: 0 11px;
		border: 1px solid rgba(148, 163, 184, 0.16);
		border-radius: 13px;
		background: linear-gradient(155deg, rgba(20, 31, 56, 0.65), rgba(10, 16, 33, 0.78));
		color: #cbd5e1;
		font-size: 13px;
		font-weight: 580;
		cursor: pointer;
		transition: border-color 0.15s ease, background-color 0.15s ease, color 0.15s ease, box-shadow 0.15s ease;
	}
	.tr-tab:hover {
		border-color: rgba(125, 211, 252, 0.36);
		color: #f8fafc;
	}
	.tr-tab[aria-pressed='true'] {
		border-color: rgba(125, 211, 252, 0.62);
		background: linear-gradient(135deg, rgba(56, 189, 248, 0.24), rgba(99, 102, 241, 0.2));
		color: #f0f9ff;
		box-shadow:
			inset 0 1px 0 rgba(255, 255, 255, 0.16),
			0 0 20px -6px rgba(56, 189, 248, 0.5);
	}
	.seal-star {
		width: 14px;
		height: 14px;
		color: #fde047;
		filter: drop-shadow(0 0 6px rgba(253, 224, 71, 0.65));
	}
	.tr-tip {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		margin: 0 0 13px;
		font-size: 13px;
		color: #cbd5e1;
	}
	.tr-badge {
		padding: 3px 10px;
		border-radius: 999px;
		background: linear-gradient(135deg, rgba(251, 191, 36, 0.16), rgba(56, 189, 248, 0.14));
		border: 1px solid rgba(251, 191, 36, 0.32);
		color: #fde68a;
		font-size: 11px;
		font-weight: 600;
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
		background: rgba(127, 29, 29, 0.34);
		border: 1px solid rgba(248, 113, 113, 0.38);
		color: #fecaca;
		font-size: 12.5px;
	}
	.puzzle-wrap {
		display: grid;
		gap: 13px;
		justify-items: center;
	}
	.tiles {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: 5px;
		width: min(100%, 408px);
		margin: 0 auto;
		padding: 6px;
		border-radius: 18px;
		border: 1px solid rgba(125, 211, 252, 0.22);
		background: rgba(7, 13, 28, 0.72);
		box-shadow: 0 16px 38px -18px rgba(2, 6, 23, 0.88);
		transition: gap 0.25s ease, padding 0.25s ease;
	}
	.tiles.is-solved {
		gap: 0;
		padding: 0;
		border-radius: 18px;
		overflow: hidden;
		border-color: rgba(52, 211, 153, 0.8);
		box-shadow:
			0 0 0 2px rgba(52, 211, 153, 0.45),
			0 0 28px rgba(52, 211, 153, 0.35);
	}
	.tiles.pairs {
		grid-template-columns: repeat(var(--cols, 4), minmax(0, 1fr));
		gap: 9px;
		width: min(100%, 536px);
		padding: 10px;
	}
	.tile-btn {
		position: relative;
		overflow: hidden;
		padding: 0;
		border: 1px solid rgba(148, 163, 184, 0.22);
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
		box-shadow: 0 0 18px rgba(56, 189, 248, 0.6);
		transform: scale(0.96);
	}
	.piece-ok {
		position: absolute;
		top: 6px;
		right: 6px;
		width: 8px;
		height: 8px;
		border-radius: 50%;
		background: #34d399;
		box-shadow: 0 0 8px rgba(52, 211, 153, 0.95);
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
		gap: 9px;
	}
	.ref-box {
		width: min(220px, 65vw);
		aspect-ratio: 1;
		overflow: hidden;
		border-radius: 15px;
		border: 1px solid rgba(125, 211, 252, 0.32);
		box-shadow: 0 14px 32px -14px rgba(2, 6, 23, 0.85);
	}
	.card-btn {
		position: relative;
		padding: 0;
		border: 0;
		background: transparent;
		aspect-ratio: 1;
		perspective: 800px;
		cursor: pointer;
	}
	.card-inner {
		position: relative;
		display: block;
		width: 100%;
		height: 100%;
		transform-style: preserve-3d;
		transition: transform 0.36s cubic-bezier(0.23, 1, 0.32, 1);
	}
	.card-btn.is-flipped .card-inner {
		transform: rotateY(180deg);
	}
	.card-face {
		position: absolute;
		inset: 0;
		border-radius: 14px;
		overflow: hidden;
		backface-visibility: hidden;
		-webkit-backface-visibility: hidden;
		border: 1px solid rgba(251, 191, 36, 0.34);
		box-shadow: 0 8px 20px -10px rgba(2, 6, 23, 0.85);
	}
	.card-back {
		background: #080f22;
	}
	.card-btn:hover:not(:disabled):not(.is-flipped) .card-back {
		border-color: rgba(253, 224, 71, 0.72);
		box-shadow: 0 0 18px -4px rgba(251, 191, 36, 0.4);
	}
	.card-front {
		transform: rotateY(180deg);
		border-color: rgba(125, 211, 252, 0.38);
		background: #0f172a;
	}
	.card-btn.is-matched .card-front {
		border-color: rgba(52, 211, 153, 0.85);
		box-shadow:
			0 0 0 1px rgba(52, 211, 153, 0.45),
			0 0 18px -4px rgba(52, 211, 153, 0.45);
	}
	.guess-layout {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 15px;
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
		max-width: 356px;
		aspect-ratio: 1;
		margin: 0 auto;
		overflow: hidden;
		border-radius: 18px;
		border: 1.5px solid rgba(125, 211, 252, 0.34);
		background: #070e20;
		box-shadow:
			0 18px 42px -18px rgba(2, 6, 23, 0.9),
			0 0 24px -10px rgba(56, 189, 248, 0.32);
	}
	.crop-frame.is-solved {
		border-color: rgba(52, 211, 153, 0.82);
		box-shadow:
			0 0 0 2px rgba(52, 211, 153, 0.3),
			0 0 28px -6px rgba(52, 211, 153, 0.45);
	}
	.crop-frame img {
		transition: transform 0.35s cubic-bezier(0.23, 1, 0.32, 1);
	}
	.scan-reticle {
		position: absolute;
		inset: 12px;
		pointer-events: none;
	}
	.scan-reticle i {
		position: absolute;
		width: 18px;
		height: 18px;
		border-color: rgba(186, 230, 253, 0.72);
		border-style: solid;
		border-width: 0;
		filter: drop-shadow(0 0 6px rgba(56, 189, 248, 0.65));
	}
	.scan-reticle .tl {
		top: 0;
		left: 0;
		border-top-width: 2px;
		border-left-width: 2px;
		border-top-left-radius: 6px;
	}
	.scan-reticle .tr {
		top: 0;
		right: 0;
		border-top-width: 2px;
		border-right-width: 2px;
		border-top-right-radius: 6px;
	}
	.scan-reticle .bl {
		bottom: 0;
		left: 0;
		border-bottom-width: 2px;
		border-left-width: 2px;
		border-bottom-left-radius: 6px;
	}
	.scan-reticle .br {
		bottom: 0;
		right: 0;
		border-bottom-width: 2px;
		border-right-width: 2px;
		border-bottom-right-radius: 6px;
	}
	.zoom-tag {
		position: absolute;
		right: 11px;
		bottom: 11px;
		padding: 3px 10px;
		border-radius: 999px;
		background: rgba(7, 13, 28, 0.8);
		backdrop-filter: blur(8px);
		border: 1px solid rgba(125, 211, 252, 0.38);
		color: #e0f2fe;
		font-size: 11px;
		font-weight: 620;
		font-variant-numeric: tabular-nums;
	}
	.choices {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 9px;
		width: 100%;
		max-width: 356px;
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
		border: 1.5px solid rgba(148, 163, 184, 0.22);
		border-radius: 15px;
		background: linear-gradient(155deg, rgba(20, 31, 56, 0.72), rgba(10, 16, 33, 0.84));
		color: #e2e8f0;
		aspect-ratio: 1;
		cursor: pointer;
		box-shadow: 0 10px 24px -14px rgba(2, 6, 23, 0.85);
		transition: border-color 0.15s ease, opacity 0.15s ease, box-shadow 0.15s ease, transform 0.12s ease;
	}
	.choice-btn:hover:not(:disabled) {
		border-color: rgba(125, 211, 252, 0.7);
		box-shadow: 0 0 22px -6px rgba(56, 189, 248, 0.45);
	}
	.choices.words .choice-btn {
		aspect-ratio: auto;
		display: flex;
		align-items: flex-start;
		gap: 10px;
		padding: 11px 13px;
		text-align: left;
		min-height: 54px;
	}
	.choice-key {
		flex: none;
		display: inline-grid;
		place-items: center;
		width: 24px;
		height: 24px;
		margin-top: 1px;
		border-radius: 8px;
		background: linear-gradient(135deg, rgba(56, 189, 248, 0.22), rgba(129, 140, 248, 0.2));
		border: 1px solid rgba(125, 211, 252, 0.32);
		color: #e0f2fe;
		font-size: 11.5px;
		font-weight: 700;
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
		border-color: rgba(248, 113, 113, 0.58);
		opacity: 0.38;
	}
	.choice-btn.is-answer {
		border-color: #34d399;
		box-shadow:
			0 0 0 2px rgba(52, 211, 153, 0.42),
			0 0 24px -4px rgba(52, 211, 153, 0.5);
	}
	.reveal-prompt {
		margin-top: 13px;
		display: grid;
		gap: 7px;
		border-color: rgba(52, 211, 153, 0.32);
	}
	.reveal-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		font-size: 12px;
		color: #99f6e4;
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
		margin-top: 15px;
		padding-top: 13px;
		border-top: 1px solid rgba(148, 163, 184, 0.14);
	}
	.tr-actions {
		display: flex;
		gap: 8px;
	}
	.tr-action-btn,
	.tr-ghost-btn {
		min-height: 39px;
		padding: 0 15px;
		border-radius: 12px;
		font-size: 13px;
		font-weight: 600;
		cursor: pointer;
		transition: border-color 0.15s ease, box-shadow 0.15s ease, background-color 0.15s ease;
	}
	.tr-action-btn {
		border: 1px solid rgba(125, 211, 252, 0.48);
		background: linear-gradient(135deg, rgba(14, 165, 233, 0.28), rgba(99, 102, 241, 0.24));
		color: #f0f9ff;
		box-shadow: 0 6px 18px -8px rgba(56, 189, 248, 0.55);
	}
	.tr-action-btn:hover {
		border-color: rgba(125, 211, 252, 0.78);
		box-shadow: 0 8px 22px -6px rgba(56, 189, 248, 0.7);
	}
	.tr-ghost-btn {
		border: 1px solid rgba(148, 163, 184, 0.22);
		background: rgba(15, 23, 42, 0.65);
		color: #cbd5e1;
	}
	.tr-ghost-btn:hover {
		border-color: rgba(148, 163, 184, 0.42);
		color: #f8fafc;
	}
	.tr-ghost-btn.is-sm {
		min-height: 28px;
		padding: 0 10px;
		font-size: 11.5px;
	}
	.tr-feedback-wrap {
		display: inline-flex;
		align-items: center;
		gap: 7px;
	}
	.record-pill {
		padding: 2px 8px;
		border-radius: 999px;
		border: 1px solid rgba(251, 191, 36, 0.55);
		background: rgba(245, 158, 11, 0.24);
		color: #fef08a;
		font-size: 11px;
		font-weight: 660;
	}
	.tr-feedback {
		font-size: 13px;
		color: #cbd5e1;
		font-variant-numeric: tabular-nums;
	}
	.tr-feedback.is-win {
		color: #6ee7b7;
		text-shadow: 0 0 12px rgba(52, 211, 153, 0.38);
	}
	@media (prefers-reduced-motion: reduce) {
		.card-inner,
		.crop-frame img,
		.tiles {
			transition: none;
		}
	}
</style>
