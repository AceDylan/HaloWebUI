<script lang="ts">
	// The observatory: a few looks a day (+1 when real work happened today); tap any found star to read its line & sign.
	import { onMount } from 'svelte';
	import { hermesBackgroundRuns, workActivity } from '$lib/stores';
	import { artUrl } from './art';
	import { constellations, constellationSign, levelOf, looksOf, STARS_NEED } from './base-data';
	import { dayKey, hash, seeded } from './rand';
	import { add, addToday, change, earn, num, prefer, save, today } from './save';
	import { claimStarGroup, groupOfConstellation, starGroupsOf, type StarGroup } from './scope-bonus';
	import { buzz, play } from './sfx';
	import { loadToday, todayCounts } from './today';
	import type { Place } from './ui';

	export let onClose: () => void;
	export let onGo: ((place: Place) => void) | null = null;

	const day = dayKey();
	let got: { id: string; coins: number; whole: boolean } | null = null;
	let inspect: string | null = null;

	onMount(() => {
		void loadToday(60_000);
	});

	$: workedToday =
		Object.values($todayCounts).some((n) => (n ?? 0) > 0) ||
		$hermesBackgroundRuns.length > 0 ||
		$workActivity.length > 0;
	$: looks = looksOf(levelOf($save, 'scope')) + (workedToday ? 1 : 0);
	$: used = today($save, 'scope');
	$: whole = constellations.filter((c) => num($save, `sky.${c.id}`) >= STARS_NEED).length;
	// the star one chose is what the glass shows first
	$: activeId = inspect ?? got?.id ?? (guardId || null);
	$: activeStar = activeId ? constellations.find((one) => one.id === activeId) ?? null : null;
	$: activeCount = activeStar ? num($save, `sky.${activeStar.id}`) : 0;
	$: activeGroup = activeStar ? groupOfConstellation(activeStar.id) : null;
	$: guardId = typeof $save.pref['sky.guard'] === 'string' ? $save.pref['sky.guard'] : '';
	$: groups = starGroupsOf($save);

	function setGuard(id: string) {
		change((s) => prefer(s, 'sky.guard', id));
		play('gem');
	}
	function claimGroup(group: StarGroup) {
		let ok = false;
		change((s) => {
			ok = claimStarGroup(s, group);
		});
		if (!ok) return play('no');
		play('win');
		buzz(35);
	}
	function jumpTo(place: Place) {
		play('tap');
		onClose();
		onGo?.(place);
	}

	/** Rather one begun than a new one, never one that is whole while others are not. */
	function look() {
		if (used >= looks) return play('no');
		const rand = seeded(hash(`scope.${day}.${used}`));
		const open = constellations.filter((c) => num($save, `sky.${c.id}`) < STARS_NEED);
		const begun = open.filter((c) => num($save, `sky.${c.id}`) > 0);
		const from = begun.length && rand() < 0.6 ? begun : open.length ? open : constellations;
		const one = from[Math.floor(rand() * from.length)];
		const done = num($save, `sky.${one.id}`) + 1 === STARS_NEED;
		const coins = Math.round((done ? 400 : 50 + Math.floor(rand() * 60)) * (1 + levelOf($save, 'scope') * 0.05));
		change((s) => {
			add(s, `sky.${one.id}`);
			addToday(s, 'scope');
			earn(s, coins);
			if (done) add(s, 'candy.in', 2);
		});
		inspect = null;
		got = { id: one.id, coins, whole: done };
		play(done ? 'win' : 'gem');
	}

	function preview(id: string) {
		if (!num($save, `sky.${id}`)) return;
		inspect = id;
		play('tap');
	}

	const path = (dots: number[][]) => dots.map((d) => d.join(',')).join(' ');
</script>

<div class="g-veil">
	<div class="g-sheet scope" role="dialog" aria-label="观星台">
		<div class="cap">
			<h3>观星台</h3>
			<span class="g-tag">星座 {whole} / {constellations.length}</span>
			{#if workedToday}<span class="g-tag is-bonus" data-halo-scope-bonus>今日干活 +1 眼</span>{/if}
			<button type="button" class="g-x" aria-label="关闭" on:click={onClose}>×</button>
		</div>
		<div class="sky" style:background-image={`url(${artUrl('space-2')})`}>
			{#if activeStar}
				{@const complete = activeCount >= STARS_NEED}
				{@const showReward = !inspect && got?.id === activeStar.id}
				<svg viewBox="0 0 100 100" aria-hidden="true">
					{#if complete}<polyline points={path(activeStar.dots)} />{/if}
					{#each activeStar.dots as [x, y], i}<circle cx={x} cy={y} r={i % 2 ? 1.6 : 2.4} class:is-dim={!complete && i % STARS_NEED >= activeCount} />{/each}
				</svg>
				<p>
					{#if showReward && got}
						<b>{got.whole ? `认出了「${activeStar.name}」` : `「${activeStar.name}」又亮了几颗`}</b> +{got.coins} 星币{got.whole ? '，两颗星糖' : ''}<br />
						{got.whole ? activeStar.line : `再看到 ${Math.max(0, STARS_NEED - activeCount)} 次就能连起来`}
					{:else}
						<b>{complete ? `「${activeStar.name}」` : `未连完的星群（${activeCount} / ${STARS_NEED}）`}</b><br />
						{complete ? activeStar.line : `再看到 ${Math.max(0, STARS_NEED - activeCount)} 次就能认出它的名字与星象签`}
					{/if}
					{#if showReward || complete}
						<span class="sign" data-halo-scope-sign>星象签：{constellationSign(activeStar.id)}</span>
					{/if}
					{#if complete && activeGroup}
						<span class="star-acts">
							<button
								type="button"
								class="g-btn is-small"
								class:is-mint={guardId === activeStar.id}
								data-halo-scope-guard={activeStar.id}
								on:click={() => activeStar && setGuard(activeStar.id)}
							>
								{guardId === activeStar.id ? '★ 我的守护星' : '设为守护星'}
							</button>
							{#if onGo}
								<button
									type="button"
									class="g-btn is-small is-sky"
									data-halo-scope-jump={activeGroup.place}
									on:click={() => activeGroup && jumpTo(activeGroup.place)}
								>
									顺星运去{activeGroup.placeLabel} ›
								</button>
							{/if}
						</span>
					{/if}
				</p>
			{:else}
				<p>对准天上，看看今晚是谁先亮。{#if whole}<small>点下方已认出的星座可以随时回看星语和星象签。</small>{/if}</p>
			{/if}
		</div>
		<div class="g-acts"><button type="button" class="g-btn is-gold" data-halo-scope-look disabled={used >= looks} on:click={look}>{used >= looks ? '今晚看完了，明天再来' : `看一眼（还有 ${looks - used} 次）`}</button></div>
		<div class="groups" data-halo-scope-groups>
			{#each groups as g (g.group.id)}
				<div class="grp" class:is-full={g.complete} data-halo-scope-group={g.group.id}>
					<span><b>{g.group.name}</b> <small>{g.done}/{g.total}</small></span>
					{#if g.complete && !g.claimed}
						<button type="button" class="g-btn is-small is-gold" data-halo-scope-group-claim={g.group.id} on:click={() => claimGroup(g.group)}>
							领 +{g.group.coins}
						</button>
					{:else if g.claimed}
						<span class="g-tag">已领</span>
					{:else if onGo}
						<button type="button" class="grp-go" on:click={() => jumpTo(g.group.place)}>{g.group.placeLabel} ›</button>
					{/if}
				</div>
			{/each}
		</div>
		<div class="book">
			{#each constellations as c (c.id)}
				{@const n = num($save, `sky.${c.id}`)}
				<button
					type="button"
					class:is-new={!n}
					class:is-on={activeId === c.id}
					disabled={!n}
					aria-pressed={activeId === c.id}
					data-halo-scope-star={c.id}
					on:click={() => preview(c.id)}
				>
					<svg viewBox="0 0 100 100" aria-hidden="true">{#if n >= STARS_NEED}<polyline points={path(c.dots)} />{/if}{#if n}{#each c.dots as [x, y], i}<circle cx={x} cy={y} r="3.4" class:is-dim={n < STARS_NEED && i % STARS_NEED >= n} />{/each}{/if}</svg>
					<b>{n >= STARS_NEED ? c.name : n ? `${n} / ${STARS_NEED}` : '?'}</b>
				</button>
			{/each}
		</div>
	</div>
</div>

<style>
	.scope {
		width: min(600px, 100%);
	}
	.cap {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px 8px;
	}
	.cap .g-x {
		margin-left: auto;
	}
	.is-bonus {
		background: #c9f5df;
	}
	.sky {
		display: grid;
		place-items: center;
		min-height: 230px;
		margin-top: 6px;
		border: 3px solid var(--ink);
		border-radius: 18px;
		background-size: 380px;
		color: #fff;
		text-align: center;
	}
	.sky svg {
		width: 170px;
	}
	.sky p {
		margin: 0 12px 10px;
		text-shadow: 0 1px 3px #000;
	}
	.sky small {
		display: block;
		margin-top: 4px;
		color: #e2d9ff;
		font-size: 12px;
	}
	.sign {
		display: inline-block;
		margin-top: 6px;
		padding: 3px 10px;
		border-radius: 999px;
		background: rgba(26, 17, 64, 0.72);
		border: 1.5px solid rgba(255, 226, 138, 0.65);
		color: #ffe8a3;
		font-size: 12px;
		font-weight: 700;
	}
	.star-acts {
		display: flex;
		flex-wrap: wrap;
		justify-content: center;
		gap: 6px;
		margin-top: 8px;
	}
	.groups {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(155px, 100%), 1fr));
		gap: 6px;
		margin-top: 10px;
	}
	.grp {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 6px;
		padding: 5px 8px;
		border: 2px solid var(--ink);
		border-radius: 12px;
		background: var(--paper);
		font-size: 12px;
	}
	.grp.is-full {
		background: #fff3c7;
	}
	.grp b {
		font-weight: 900;
	}
	.grp-go {
		padding: 2px 6px;
		border: 0;
		background: none;
		color: var(--soft);
		font-size: 11.5px;
		font-weight: 800;
		cursor: pointer;
	}
	polyline {
		fill: none;
		stroke: #ffe28a;
		stroke-width: 1.6;
	}
	circle {
		fill: #fff6cf;
	}
	circle.is-dim {
		opacity: 0.25;
	}
	.book {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(82px, 1fr));
		gap: 8px;
		margin-top: 14px;
	}
	.book button {
		padding: 4px;
		border: 3px solid var(--ink);
		border-radius: 14px;
		background: #2b1c66;
		color: #fff;
		font-size: 12px;
		cursor: pointer;
	}
	.book button.is-on {
		background: #432b99;
		outline: 3px solid var(--gold);
	}
	.book button.is-new {
		opacity: 0.45;
		cursor: default;
	}
	.book svg {
		display: block;
		width: 56px;
		height: 50px;
		margin: auto;
	}
</style>
