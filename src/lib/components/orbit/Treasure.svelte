<script lang="ts">
	import { onDestroy } from 'svelte';
	import type { GalleryImage } from '$lib/utils/image-studio-storage';
	import { shuffle } from './orbit';
	export let images: GalleryImage[] = [];
	export let owner: string | undefined;
	const modes = ['局部猜图', '九宫格', '记忆翻牌', '猜提示词'];
	const tips = [
		'根据放大的局部，选出原图。',
		'依次点两块交换位置，还原画面。',
		'翻开两张相同的图，找齐所有对子。',
		'哪段提示词生成了这张图？'
	];
	const pool = [...new Map(images.filter((i) => i.url).map((i) => [i.url, i])).values()];
	const prompts = [
		...new Map(pool.filter((i) => i.prompt?.trim()).map((i) => [i.prompt.trim(), i])).values()
	];
	const key = 'treasure.' + owner + '.' + new Date().toLocaleDateString('sv-SE');
	let mode = 0,
		tiles: number[] = [],
		choices: GalleryImage[] = [],
		target: GalleryImage,
		first = -1,
		second = -1,
		matched: number[] = [],
		moves = 0,
		result = '',
		hint = '',
		wins: number[] = [],
		broken = false;
	let wait: ReturnType<typeof setTimeout>;
	onDestroy(() => clearTimeout(wait));
	try {
		const data = JSON.parse(localStorage.getItem(key) || '[]');
		if (Array.isArray(data)) wins = data;
	} catch {
		wins = [];
	}
	function deal(m: number, daily = false) {
		clearTimeout(wait);
		let seed = Math.abs(Math.sin(Math.floor(Date.now() / 86400000) + m));
		const rand = daily ? () => (seed = (seed * 9301 + 49297) % 1) : Math.random;
		mode = m;
		moves = 0;
		first = second = -1;
		matched = [];
		broken = false;
		result = hint = '';
		choices = shuffle(mode === 3 ? prompts : pool, rand).slice(0, m === 2 ? 6 : 4);
		target = choices[Math.floor(rand() * choices.length)];
		const ids = m === 1 ? Array.from({ length: 9 }, (_, i) => i) : choices.map((_, i) => i);
		tiles = shuffle(m === 2 ? [...ids, ...ids] : ids, rand);
		if (m === 1 && tiles.every((v, i) => v === i)) tiles.reverse();
	}
	function win() {
		result = '寻宝成功 · ' + moves + ' 步';
		if (!wins.includes(mode)) wins = [...wins, mode];
		try {
			localStorage.setItem(key, JSON.stringify(wins));
		} catch {
			hint = '今日印章仅本次有效';
		}
	}
	function pick(i: number) {
		if (second >= 0 || result || matched.includes(i)) return;
		if (mode === 0 || mode === 3) {
			moves++;
			if (choices[i] === target) win();
			else {
				hint = '线索不符，再猜一次';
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
			[tiles[first], tiles[i]] = [tiles[i], tiles[first]];
			first = -1;
			if (tiles.every((v, j) => v === j)) win();
		} else if (tiles[first] === tiles[i]) {
			matched = [...matched, first, i];
			first = -1;
			if (matched.length === tiles.length) win();
		} else {
			second = i;
			wait = setTimeout(() => (first = second = -1), 800);
		}
	}
	deal(0, true);
</script>

<small>今日印章 {wins.length}/4 · 使用当前已载入的 {pool.length} 张图</small>
<nav class="orbit-row">
	{#each modes as label, i}<button aria-pressed={mode === i} on:click={() => deal(i, true)}
			>{label}{wins.includes(i) ? ' ✓' : ''}</button
		>{/each}
</nav>
{#if choices.length < (mode === 1 ? 1 : 2)}
	<p>
		至少需要{mode === 1
			? '一张图片'
			: mode === 3
				? '两段不同的提示词'
				: '两张不同的图'}，请清除筛选或载入更多。
	</p>
{:else}
	<p>{tips[mode]} · {moves} 步</p>
	{#if broken}<p role="alert">图片无法载入，请换一局或刷新图库。</p>{/if}
	{#if mode === 1 || mode === 2}
		<div class="tiles" class:pairs={mode === 2}>
			{#each tiles as id, i}
				<button
					aria-label={'第 ' + (i + 1) + ' 格'}
					aria-pressed={first === i}
					disabled={!!result || matched.includes(i) || second >= 0}
					on:click={() => pick(i)}
				>
					{#if mode === 1}<img
							class="piece"
							style:left={-(id % 3) * 100 + '%'}
							style:top={-Math.floor(id / 3) * 100 + '%'}
							src={target.url}
							alt=""
							on:error={() => (broken = true)}
						/>
					{:else if matched.includes(i) || first === i || second === i}<img
							src={choices[id].url}
							alt="翻面"
							on:error={() => (broken = true)}
						/>
					{:else}✦{/if}
				</button>
			{/each}
		</div>
		{#if mode === 1}<details>
				<summary>查看原图</summary><img class="sample" src={target.url} alt="参考图" />
			</details>{/if}
	{:else}
		<div class="orbit-grid">
			<div class="crop">
				<img
					class:zoom={mode === 0 && !result}
					src={target.url}
					alt="题图"
					on:error={() => (broken = true)}
				/>
			</div>
			<div class="choices" class:words={mode === 3}>
				{#each choices as c, i}
					<button
						disabled={!!result || matched.includes(i)}
						aria-pressed={!!result && target === c}
						on:click={() => pick(i)}
					>
						{#if mode === 0}<img
								src={c.url}
								alt={'选项 ' + (i + 1)}
								on:error={() => (broken = true)}
							/>{:else}{c.prompt}{/if}
					</button>{/each}
			</div>
		</div>
	{/if}
{/if}
<div class="orbit-row">
	<button on:click={() => deal(mode)}>换一局</button><strong aria-live="polite"
		>{result || hint}</strong
	>
</div>

<style>
	.tiles,
	.choices {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: 4px;
		max-width: min(100%, 48dvh);
		margin: 12px auto;
	}
	.tiles.pairs {
		grid-template-columns: repeat(4, minmax(0, 1fr));
		max-width: min(100%, 64dvh);
	}
	.tiles button,
	.choices button {
		position: relative;
		overflow: hidden;
		padding: 0;
		aspect-ratio: 1;
		font-size: 24px;
	}
	.tiles button[aria-pressed='true'] {
		outline: 3px solid #64ffee;
		z-index: 1;
	}
	img {
		width: 100%;
		height: 100%;
		object-fit: cover;
	}
	img.piece {
		position: absolute;
		max-width: none;
		width: 300%;
		height: 300%;
	}
	.sample,
	.crop {
		aspect-ratio: 1;
		max-width: min(100%, 36dvh);
		overflow: hidden;
		border-radius: 16px;
		margin: 12px auto;
	}
	.zoom {
		transform: scale(3.5);
	}
	.choices {
		grid-template-columns: repeat(2, minmax(0, 1fr));
		max-width: min(100%, 36dvh);
		width: 100%;
	}
	.words {
		display: flex;
		flex-direction: column;
		max-width: 100%;
	}
	.words button {
		aspect-ratio: auto;
		text-align: left;
		padding: 8px;
		font-size: 13px;
		max-height: 110px;
		overflow: auto;
	}
</style>
