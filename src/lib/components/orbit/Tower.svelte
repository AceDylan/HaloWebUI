<script lang="ts">
	// 星际塔防: which map, which pilot, what to research. The round itself is Defend.svelte.
	import { onMount } from 'svelte';
	import { listHermesJobs } from '$lib/apis/hermes';
	import { hermesBackgroundRuns, user } from '$lib/stores';
	import { formatError } from '$lib/utils/format-error';
	import { artUrl } from './art';
	import { levelOf, steady } from './base-data';
	import { crewBook, roster } from './crew-live';
	import { TOWER_ALERT_ALLOY, TOWER_ALERT_COINS, towerLiveOf } from './live-boosts';
	import { masterBonus } from './mastery';
	import Defend from './Defend.svelte';
	import { countSettled, cronErrandKey, nests, settleCron } from './errands';
	import { fixedNow } from './gate-repair';
	import { crew, pilotLevel, type Fleet } from './orbit';
	import { dayKey, hash } from './rand';
	import { add, addToday, atLeast, buy, change, earn, keepRound, keptRound, num, prefer, save } from './save';
	import { rescuing } from './rescue';
	import { play } from './sfx';
	import { loadToday, todayCounts } from './today';
	import { maps, power, quickMap, QUICK_WAVES, RESEARCH_MAX, researchCost, researchOf, skills, starKey, tiers, towers, type Mode, type TowerId } from './tower-data';
	import { NEST_HP, type Round, type Setup } from './tower-engine';
	import { TOWER_SYNERGIES, unlockedTowerSupports, type TowerSupportId } from './tower-synergy';
	import type { Place } from './ui';

	export let fleet: Fleet;
	export let go: (to: Place) => void;

	let tab: 'map' | 'lab' = 'map';
	let setup: Setup | null = null;
	let kept: Round | null = keptRound<Round>('tower');
	let resumed: Round | null = null;
	let no = 0;
	let chosen = -1;
	let pickedSupport: TowerSupportId | '' = '';
	let tier = Math.max(0, Math.min(tiers.length - 1, Number($save.pref['td.tier'] ?? 0)));

	const admin = $user?.role === 'admin';
	let armedNestId = '';
	let rerunningNestId = '';
	let nestNotice = '';
	let nestError = '';

	async function rerunNest(nest: { id: string; name: string }) {
		if (!admin || rerunningNestId) return;
		if (armedNestId !== nest.id) {
			armedNestId = nest.id;
			nestError = '';
			play('tap');
			return;
		}
		armedNestId = '';
		rerunningNestId = nest.id;
		nestError = '';
		try {
			const job = (await listHermesJobs(localStorage.token)).find((one) => one.id === nest.id);
			if (!job) throw new Error('这条定时任务已经不在了');
			await settleCron(job, 'run');
			const coins = countSettled('cron', cronErrandKey(job));
			nestNotice = `「${nest.name}」又发了一船，跑成了虫巢才会散${coins ? `，先给你 ${coins} 星币` : ''}`;
			nests.update((list) => list);
			play('win');
		} catch (error) {
			nestError = formatError(error, '重跑失败，请去星际物流检查');
			play('no');
		} finally {
			rerunningNestId = '';
		}
	}

	onMount(() => {
		void loadToday(30_000);
	});

	$: all = tiers.map((_, d) => maps.map((_, i) => num($save, starKey(d, i))));
	$: stars = all[tier];
	$: cleared = all[0].filter((n) => n > 0).length;
	$: open = Math.min(maps.length - 1, cleared);
	/** a harder map opens once the one before it in difficulty is held with two stars */
	$: isOpen = (i: number) => (tier ? all[tier - 1][i] >= 2 : i <= open);
	$: first = tier ? Math.max(0, maps.findIndex((_, i) => isOpen(i) && !stars[i])) : open;
	$: at = chosen >= 0 && isOpen(chosen) ? chosen : first;
	$: ready = isOpen(at);
	$: pilot = Math.min(2, Math.max(0, Number($save.pref.pilot ?? 0)));
	$: arsenal = towers.filter((t) => cleared >= t.after).map((t) => t.id);
	$: guard = steady(levelOf($save, 'guard'));
	$: liveTower = towerLiveOf($roster, $crewBook, $save, pilot, (fault) => fixedNow(fault));
	$: gatewayCallsToday = Object.values($crewBook?.calls?.today ?? {}).reduce((sum, row) => sum + (row.n ?? 0), 0);
	$: supports = unlockedTowerSupports($todayCounts, $hermesBackgroundRuns.length, gatewayCallsToday);
	$: activeSupport =
		supports.find((s) => s.id === pickedSupport) ?? supports[0] ?? null;

	function begin(mode: Mode) {
		if (mode === 'campaign' && !ready) return play('no');
		const seed = mode === 'quick' ? hash(`td.${dayKey()}.${num($save, 'td.quick')}`) : mode === 'campaign' ? hash(`td.map.${at}`) : (Date.now() ^ (Math.random() * 1e9)) >>> 0;
		const map = mode === 'campaign' ? at : quickMap(seed, open);
		kept = resumed = null;
		keepRound('tower', null);
		setup = {
			mode,
			map,
			seed,
			tier: mode === 'campaign' ? tier : 0,
			arsenal,
			pilot,
			pilotLevel: pilotLevel(fleet.tasks[pilot]),
			waves: mode === 'quick' ? QUICK_WAVES : mode === 'campaign' ? maps[at].waves : 0,
			energy: 170 + guard * 12 + liveTower.energyBonus,
			nests: $nests.length,
			research: Object.fromEntries(towers.map((t) => [t.id, num($save, `tw.${t.id}`)])) as Partial<Record<TowerId, number>>,
			support: activeSupport?.id
		};
		no++;
		play('ult');
	}
	function resume() {
		if (!kept) return;
		resumed = kept;
		setup = kept.setup;
		kept = null;
		no++;
	}
	function onEnd(e: CustomEvent<{ won: boolean; stars: number; waves: number; coins: number; round: Round }>) {
		const { won, stars: got, waves, coins, round } = e.detail;
		const { mode, map } = round.setup;
		const hard = round.setup.tier ?? 0;
		const fresh = mode === 'campaign' && won && !num($save, starKey(hard, map));
		const alertWin = won && liveTower.alert && !liveTower.alert.claimed;
		change((s) => {
			earn(s, coins + (fresh ? 120 * tiers[hard].pay : 0) + (alertWin ? TOWER_ALERT_COINS : 0));
			if (alertWin) {
				addToday(s, 'td.alert');
				add(s, 'alloy.in', TOWER_ALERT_ALLOY);
			}
			add(s, 'td.waves', waves);
			add(s, 'td.kills', round.kills);
			addToday(s, 'defend');
			addToday(s, 'waves', waves);
			if (mode === 'quick') add(s, 'td.quick');
			if (mode === 'campaign' && won) atLeast(s, starKey(hard, map), got);
			if (mode === 'endless') atLeast(s, 'td.best', waves);
		});
	}
	function research(id: TowerId) {
		const n = num($save, `tw.${id}`);
		if (n >= RESEARCH_MAX || !buy(researchCost(n), (s) => atLeast(s, `tw.${id}`, n + 1))) return play('no');
		play('level');
	}
	function leave() {
		setup = null;
		kept = keptRound<Round>('tower');
	}
</script>

{#if setup}
	{#key no}
		<Defend {setup} bonus={masterBonus($save, 'tower')} open={arsenal} kept={resumed} on:end={onEnd} on:again={() => setup && begin(setup.mode)} on:leave={leave} />
	{/key}
{:else}
	<div class="g-roll menu" style:--wall={`url(${artUrl(`space-${maps[at].sky}`)})`}>
		<div class="g-tabs">
			<button type="button" aria-pressed={tab === 'map'} on:click={() => (tab = 'map')}>布防</button>
			<button type="button" aria-pressed={tab === 'lab'} on:click={() => (tab = 'lab')}>炮塔研究</button>
		</div>
		<div class="grid">
			{#if tab === 'map'}
				{#if kept}
					<section class="g-card go">
						<img src={artUrl('icon-shield')} alt="" />
						<div><h3>上一局还在</h3><small>{maps[kept.setup.map].name} · 第 {kept.wave} 波 · 核心 {kept.core}</small></div>
						<button type="button" class="g-btn is-mint" on:click={resume}>接着守</button>
					</section>
				{/if}
				{#if $nests.length || nestNotice}
					<section class="g-card go nest-card" data-halo-tower-nests={$nests.length}>
						<img src={artUrl('foe-0')} alt="" />
						<div class="nest-body">
							{#if $nests.length}
								<h3>{$nests.length} 个虫巢</h3>
								<small>上次没跑成的定时任务：{$nests.map((one) => one.name).join('、')}。虫群因此壮了 {Math.round($nests.length * NEST_HP * 100)}%，跑成了才会消失。</small>
								{#if admin}
									<div class="nest-ops">
										{#each $nests as one (one.id)}
											<button
												type="button"
												class="g-btn is-small"
												class:is-coral={armedNestId === one.id}
												disabled={rerunningNestId === one.id || rescuing(one.id)}
												data-halo-tower-rerun={one.id}
												on:click={() => void rerunNest(one)}
											>
												{rerunningNestId === one.id
													? '重跑中…'
													: rescuing(one.id)
														? `等「${one.name.slice(0, 12)}」到港`
													: armedNestId === one.id
														? `确认重跑「${one.name.slice(0, 12)}」`
														: `原地重跑「${one.name.slice(0, 12)}」`}
											</button>
										{/each}
									</div>
								{/if}
							{/if}
							{#if nestNotice}<small class="nest-ok" role="status" data-halo-tower-nest-ok>{nestNotice}</small>{/if}
							{#if nestError}<small class="nest-err" role="alert">{nestError}</small>{/if}
						</div>
						<button type="button" class="g-btn is-sky" on:click={() => go('cargo')}>去星际物流 ›</button>
					</section>
				{/if}
				<section class="g-card">
					<div class="pilots" role="group" aria-label="谁来指挥">
						{#each crew as c, i}
							<button type="button" aria-pressed={pilot === i} style:--tint={c.tint} on:click={() => { play('tap', 1 + i * 0.12); change((s) => prefer(s, 'pilot', i)); }}>
								<img src={artUrl(`face-${i}`)} alt="" /><span><b>{c.name}</b><small>{skills[i].name}</small></span>
							</button>
						{/each}
					</div>
					<p class="skill">{skills[pilot].note}。{crew[pilot].name} 做过 {fleet.tasks[pilot]} 件真任务，炮塔伤害 +{pilotLevel(fleet.tasks[pilot])}%{#if liveTower.pilotReason}；{liveTower.pilotReason}{/if}。</p>
				</section>
				{#if liveTower.alert}
					<section class="g-card go alert-card" data-halo-tower-alert={liveTower.alert.kind}>
						<img src={artUrl(`boss-fault-${liveTower.alert.kind}`)} alt="" />
						<div>
							<h3>网关警报 · {liveTower.alert.bossName}</h3>
							<small>
								近 7 天 {liveTower.alert.model} 触发 {liveTower.alert.count} 次；{liveTower.alert.claimed
									? '今日警报加赏已领'
									: `今天守赢任意一局额外奖 +${TOWER_ALERT_COINS} 星币、+${TOWER_ALERT_ALLOY} 合金`}
							</small>
						</div>
						{#if !liveTower.alert.claimed}
							<button type="button" class="g-btn is-small is-gold" on:click={() => begin('quick')}>去守一波</button>
						{:else}
							<span class="g-tag">已巡防</span>
						{/if}
					</section>
				{/if}
				{#if supports.length}
					<section class="g-card supports" data-halo-tower-supports>
						<div class="cap">
							<h3>今日真活防线支援</h3>
							<small>今天在 HaloWebUI 做过的真事会带进塔防（选 1 条带出战）</small>
						</div>
						<div class="sup-list" role="group" aria-label="选择真活防线支援">
							{#each supports as sup (sup.id)}
								<button
									type="button"
									aria-pressed={activeSupport?.id === sup.id}
									data-halo-tower-support={sup.id}
									on:click={() => { pickedSupport = sup.id; play('tap'); }}
								>
									<img src={artUrl(sup.art)} alt="" />
									<span><b>{sup.name}</b><small>{sup.note}</small></span>
								</button>
							{/each}
						</div>
					</section>
				{/if}
				<section class="g-card go quick">
					<img src={artUrl('tower-rocket')} alt="" />
					<div><h3>快速防守</h3><small>{QUICK_WAVES} 波，两三分钟，等报告的时候刚好</small></div>
					<button type="button" class="g-btn is-coral" on:click={() => begin('quick')}>开守</button>
				</section>
				<section class="g-card">
					<div class="cap"><h3>战役</h3><small>{tier ? '同一关的上一档守到两星，这里就开放' : '一路打过去，解锁新的炮塔'}</small></div>
					<div class="tiers" role="group" aria-label="难度">
						{#each tiers as t, d}
							<button type="button" aria-pressed={tier === d} style:--tint={t.color} on:click={() => { tier = d; chosen = -1; change((s) => prefer(s, 'td.tier', d)); play('tap', 1 + d * 0.1); }}><b>{t.name}</b><small>★ {all[d].reduce((n, x) => n + x, 0)} / {maps.length * 3}</small></button>
						{/each}
					</div>
					<ol class="path">
						{#each maps as m, i}
							<li>
								<button type="button" disabled={!isOpen(i)} aria-pressed={at === i} aria-label={`第 ${i + 1} 关 ${m.name}`} style:--bg={`url(${artUrl(`space-${m.sky}`)})`} on:click={() => { chosen = i; play('tap'); }}>
									{#if !isOpen(i)}?{:else}
										<svg viewBox="-0.5 -0.5 11 11" aria-hidden="true">{#each m.paths as p}<polyline points={p.map(([x, y]) => `${x + 0.5},${y + 0.5}`).join(' ')} />{/each}</svg>
									{/if}
								</button>
								<span aria-hidden="true">{#each [1, 2, 3] as n}<i class:is-on={stars[i] >= n}>★</i>{/each}</span>
							</li>
						{/each}
					</ol>
					<div class="go">
						<img src={artUrl(`boss-${maps[at].boss}`)} alt="" />
						<div><h3>第 {at + 1} 关 · {maps[at].name}</h3><small>{maps[at].waves} 波{tier ? `，虫群生命 ×${(tiers[tier].hp / tiers[0].hp).toFixed(1)}，星币 ×${tiers[tier].pay}` : ''}{maps[at].paths.length > 1 ? `，从 ${maps[at].paths.length} 条路来` : ''}{towers.find((t) => t.after === cleared + 1) && !tier && at === open ? `。过关解锁${towers.find((t) => t.after === cleared + 1)?.name}` : ''}</small></div>
						<button type="button" class="g-btn is-coral" disabled={!ready} on:click={() => begin('campaign')}>出战</button>
					</div>
				</section>
				<section class="g-card go">
					<img src={artUrl('icon-cup')} alt="" />
					<div><h3>无尽防守</h3><small>{cleared >= 3 ? `最远第 ${num($save, 'td.best')} 波` : '通过战役第 3 关后开放'}</small></div>
					<button type="button" class="g-btn is-sky" disabled={cleared < 3} on:click={() => begin('endless')}>挑战</button>
				</section>
			{:else}
				<section class="g-card">
					<div class="cap"><h3>炮塔研究</h3><small>前十级每级伤害 +8%，之后每级 +5%，一直有效</small></div>
					<div class="mods">
						{#each towers as t (t.id)}
							{@const n = num($save, `tw.${t.id}`)}
							{@const locked = cleared < t.after}
							<div class="mod" class:is-locked={locked}>
								<img src={artUrl(`tower-${t.id}`)} alt="" />
								<div><b>{t.name}</b> <span class="g-tag">{n} / {RESEARCH_MAX}</span>{#if n}<span class="g-tag">+{Math.round(researchOf(n) * 100)}%</span>{/if}<small>{locked ? `战役通过第 ${t.after} 关后解锁` : `${t.note}。3 级${t.ups[0]}，5 级${t.ups[1]}`}</small></div>
								{#if n >= RESEARCH_MAX}<b>满级</b>{:else if !locked}
									<button type="button" class="g-btn is-small is-gold" on:click={() => research(t.id)}><img src={artUrl('icon-coin')} alt="星币" />{researchCost(n)}</button>
								{/if}
							</div>
						{/each}
					</div>
					<p><small>两座同级的合成一座，伤害是原来的 {power(2).toFixed(1)} 倍。防御中心升级会让开局能量更多（现在 {170 + guard * 12}）。</small></p>
				</section>
				<section class="g-card" data-halo-tower-synergy-guide>
					<div class="cap"><h3>防线阵型协同</h3><small>场上有对应炮塔组合就会自动激活，点击炮塔还可切换集火目标</small></div>
					<div class="syn-grid">
						{#each TOWER_SYNERGIES as s (s.id)}
							<div class="syn-item" style:--syn={s.color}>
								<b>{s.name}</b>
								<span class="g-tag">{s.need}</span>
								<small>{s.note}</small>
							</div>
						{/each}
					</div>
				</section>
			{/if}
		</div>
	</div>
{/if}

<style>
	.menu {
		background: var(--wall) center / 620px;
	}
	.grid {
		display: grid;
		gap: 12px;
		padding: 12px;
	}
	.pilots {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: 8px;
	}
	.pilots button {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 5px;
		border: 3px solid var(--ink);
		border-radius: 16px;
		background: var(--tint);
		color: var(--ink);
		text-align: left;
		cursor: pointer;
		opacity: 0.6;
	}
	.pilots button[aria-pressed='true'] {
		opacity: 1;
		box-shadow: 0 4px 0 var(--ink);
	}
	.pilots img {
		width: 44px;
		height: 44px;
		border: 2px solid var(--ink);
		border-radius: 12px;
		object-fit: cover;
	}
	.pilots small {
		display: block;
		line-height: 1.2;
	}
	.skill {
		margin: 9px 0 0;
		font-weight: 650;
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
	.go div {
		flex: 1;
		min-width: 0;
	}
	h3 {
		margin: 0;
		font-size: 16px;
		font-weight: 900;
	}
	.cap {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: 0 10px;
		margin-bottom: 8px;
	}
	.tiers {
		display: grid;
		grid-template-columns: repeat(4, minmax(0, 1fr));
		gap: 6px;
		margin-bottom: 11px;
	}
	.tiers button {
		padding: 5px 2px;
		border: 3px solid var(--ink);
		border-radius: 14px;
		background: var(--paper);
		color: var(--ink);
		cursor: pointer;
	}
	.tiers button[aria-pressed='true'] {
		background: var(--tint);
		box-shadow: 0 3px 0 var(--ink);
		color: #fff;
	}
	.tiers small {
		display: block;
		color: inherit;
		white-space: nowrap;
	}
	.path {
		display: grid;
		grid-template-columns: repeat(5, minmax(0, 1fr));
		gap: 8px;
		margin: 0 0 12px;
		padding: 0;
		list-style: none;
		text-align: center;
	}
	.path button {
		display: grid;
		place-items: center;
		width: min(100%, 92px);
		margin: auto;
		aspect-ratio: 1;
		padding: 5px;
		border: 3px solid var(--ink);
		border-radius: 18px;
		background: var(--bg) center / 200px;
		color: #fff;
		font-size: 20px;
		font-weight: 900;
		cursor: pointer;
	}
	.path button:disabled {
		filter: grayscale(0.8) brightness(0.7);
	}
	.path button[aria-pressed='true'] {
		outline: 4px solid var(--gold);
	}
	.path svg {
		width: 100%;
		height: 100%;
	}
	polyline {
		fill: none;
		stroke: #fff8ea;
		stroke-width: 0.9;
		stroke-linejoin: round;
	}
	.path i {
		color: rgba(42, 20, 64, 0.2);
		font-size: 13px;
		font-style: normal;
	}
	.path i.is-on {
		color: #f2a51a;
	}
	.mods {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(320px, 100%), 1fr));
		gap: 10px 18px;
	}
	.mod {
		display: flex;
		align-items: center;
		gap: 10px;
	}
	.mod.is-locked {
		opacity: 0.55;
	}
	.mod img {
		width: 54px;
	}
	.mod button img {
		width: 18px;
	}
	.mod div {
		flex: 1;
		min-width: 0;
	}
	.mod small {
		display: block;
		line-height: 1.35;
	}
	.alert-card {
		background: #fff2d6;
	}
	.supports {
		background: #eef7ff;
	}
	.sup-list {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(210px, 100%), 1fr));
		gap: 8px;
	}
	.sup-list button {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 6px 9px;
		border: 2.5px solid var(--ink);
		border-radius: 14px;
		background: var(--paper);
		color: var(--ink);
		text-align: left;
		cursor: pointer;
	}
	.sup-list button[aria-pressed='true'] {
		background: var(--gold);
		box-shadow: 0 3px 0 var(--ink);
	}
	.sup-list img {
		width: 30px;
		height: 30px;
		flex: none;
		object-fit: contain;
	}
	.sup-list b,
	.sup-list small {
		display: block;
		line-height: 1.3;
	}
	.syn-grid {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(200px, 100%), 1fr));
		gap: 8px;
	}
	.syn-item {
		display: grid;
		gap: 3px;
		padding: 8px 10px;
		border: 2.5px solid var(--ink);
		border-radius: 14px;
		background: color-mix(in srgb, var(--syn) 14%, var(--paper));
	}
	.syn-item b {
		font-weight: 900;
	}
	.syn-item .g-tag {
		justify-self: start;
		background: var(--paper);
	}
	.nest-body {
		display: grid;
		gap: 6px;
	}
	.nest-ops {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}
	.nest-ok {
		color: #1e6b43;
		font-weight: 750;
	}
	.nest-err {
		color: #b42318;
		font-weight: 750;
	}
	@media (max-width: 599px) {
		.pilots button {
			flex-direction: column;
			gap: 2px;
			text-align: center;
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
