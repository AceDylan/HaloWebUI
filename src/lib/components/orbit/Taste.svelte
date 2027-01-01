<script lang="ts">
	// 我的眼光: whom one mostly picks while the names are covered, and every play that comes up in real
	// work, with where to find it and what is left of it today.
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { getImageTaste, type ImageTaste } from '$lib/apis/image-studio';
	import { config, models, modelsStatus, user } from '$lib/stores';
	import { knownModels, libraryDestinations, teamsDestination } from '$lib/utils/destinations';
	import { artUrl } from './art';
	import { FAVOURITE, nameOfModel, tasteList, type TasteOf } from './blind';
	import { leftToday } from './perk';
	import { plays } from './plays';
	import { save } from './save';

	/** out of the port, to the page of a play */
	export let leave: () => void;

	const BOARD = 5;
	const boards: Array<{ of: TasteOf; name: string; empty: string }> = [
		{ of: 'i', name: '画画，你常挑', empty: '生图开着「对比」时蒙眼挑几次，这里就会有数。' },
		{ of: 'd', name: '回答，你常挑', empty: '讨论或聊天对比里打开「蒙眼比」挑几次，这里就会有数。' }
	];
	let themes: ImageTaste[] = [];
	$: known = themes.map((t) => ({ ...t, by: nameOfModel($save, t.model) })).filter((t) => t.by);

	onMount(() => {
		getImageTaste(localStorage.token).then(
			(found) => (themes = found.themes),
			() => undefined // the boards say enough
		);
	});

	// only what this account can open
	$: list = knownModels($models as Parameters<typeof knownModels>[0], $modelsStatus);
	$: pages = new Set(['chat', ...libraryDestinations($config, $user, list).map((d) => d.key), ...(teamsDestination($config, $user, list) ? ['teams'] : [])]);
	$: open = plays.filter((play) => pages.has(play.page));

	function go(href: string) {
		leave();
		void goto(href);
	}
</script>

<div class="g-roll">
	<div class="wrap">
		<div class="two">
			{#each boards as board (board.of)}
				{@const rows = tasteList($save, board.of).slice(0, BOARD)}
				<section class="g-card" aria-label={board.name}>
					<h3>{board.name}</h3>
					{#if rows.length}
						<ol>
							{#each rows as row (row.key)}
								<li>
									<b>{row.name}</b>
									<small>{row.shown} 次里挑中 {row.won} 次</small>
									<span class="g-bar"><i style:width={`${Math.round((row.won / row.shown) * 100)}%`}></i></span>
								</li>
							{/each}
						</ol>
						{#if rows[0].shown < FAVOURITE.shown}<p>出场满 {FAVOURITE.shown} 次以后才说得准。</p>{/if}
						{#if board.of === 'i' && known.length}<p>{known.map((t) => `画「${t.name}」多半挑 ${t.by}`).join('，')}。</p>{/if}
					{:else}
						<p>{board.empty}</p>
					{/if}
				</section>
			{/each}
		</div>

		<section class="g-card" aria-label="干活时会碰到的玩法">
			<h3>干活时会碰到的</h3>
			<ul>
				{#each open as play (play.id)}
					{@const left = leftToday($save, play.kind)}
					{@const told = play.told($save)}
					<li class="play" data-halo-play={play.id}>
						<img src={artUrl(play.icon)} alt="" />
						<div>
							<b>{play.name}</b>
							{#if told}<em>{told}</em>{/if}
							<small>{play.when}</small>
							{#if left !== Infinity}<small class="left">{left ? `今天还有 ${left} 次有星币` : '今天的星币领完了，照样能玩'}</small>{/if}
						</div>
						<button type="button" class="g-btn is-small" aria-label={`去${play.name}的地方`} on:click={() => go(play.href)}>去看看</button>
					</li>
				{/each}
			</ul>
		</section>
	</div>
</div>

<style>
	.wrap {
		display: grid;
		gap: 14px;
		padding: 14px;
	}
	.two {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(300px, 100%), 1fr));
		gap: 14px;
	}
	h3 {
		margin: 0 0 6px;
		font-size: 16px;
		font-weight: 900;
	}
	ol,
	ul {
		margin: 0;
		padding: 0;
		list-style: none;
	}
	ol li {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: 2px 10px;
		padding: 5px 0;
	}
	ol small {
		flex: none;
	}
	ol b {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	ol .g-bar {
		flex: 0 0 100%;
	}
	p {
		margin: 6px 0 2px;
		color: var(--soft);
	}
	.play {
		display: flex;
		align-items: center;
		gap: 12px;
		padding: 10px 0;
	}
	.play + .play {
		border-top: 2px dashed rgb(42 20 64 / 0.16);
	}
	.play img {
		flex: none;
		width: 44px;
		height: 44px;
		object-fit: contain;
	}
	.play div {
		flex: 1;
		min-width: 0;
	}
	.play b {
		margin-right: 6px;
		font-size: 15px;
		font-weight: 900;
	}
	.play em {
		color: #7a3fb4;
		font-size: 12.5px;
		font-style: normal;
		font-weight: 800;
	}
	.play small {
		display: block;
	}
	.left {
		opacity: 0.75;
	}
	.play button {
		flex: none;
	}
</style>
