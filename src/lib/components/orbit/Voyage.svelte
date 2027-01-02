<script lang="ts">
	import { onMount } from 'svelte';
	import { config, hermesBackgroundRuns, models, user } from '$lib/stores';
	import { hermesModelSelection } from '$lib/utils/hermes';
	import { artUrl } from './art';
	import { crewBook, roster } from './crew-live';
	import { voyageLiveOf } from './live-boosts';
	import { crew, flightBonus, pilotLevel, type Fleet } from './orbit';
	import { dispatchFromPort, PILOT_RUNNER_CMD, pilotRecentVoyages } from './port-ops';
	import { dayKey, hash, seeded, shuffle } from './rand';
	import { add, addToday, atLeast, buy, change, earn, num, prefer, save, today } from './save';
	import { play } from './sfx';
	import { loadToday, todayCounts } from './today';
	import { clockText, portGo } from './ui';
	import { loadVoyages, voyages } from './voyages';
	import Fly from './Fly.svelte';
	import {
		bossArt,
		chapters,
		chipOf,
		ENDLESS_AFTER,
		grades,
		lordOf,
		moduleCost,
		modules,
		mutators,
		pilots,
		skyArt,
		starKey,
		TRAIN_MAX,
		trainCost,
		trainOf,
		weaponOf,
		weapons,
		type Module,
		type MutatorId,
		type Weapon
	} from './voyage-data';
	import type { Mode, Run, Setup } from './voyage-engine';
	import { unlockedVoyageContracts, VOYAGE_SYNERGIES, type VoyageContractId } from './voyage-synergy';
	import { levelOf } from './base-data';
	import { masterBonus } from './mastery';

	export let fleet: Fleet;
	export let alloy: number;

	let tab: 'map' | 'hangar' = 'map';
	let flight: Setup | null = null;
	let flightNo = 0;
	let pickedContract: VoyageContractId | '' = '';

	const admin = $user?.role === 'admin';
	onMount(() => {
		void loadToday(30_000);
		if (admin) void loadVoyages(30_000);
	});

	$: recentTrips = admin ? pilotRecentVoyages($voyages, pilot, 2) : [];

	function dispatchVoyage(text: string) {
		if (!admin || !$portGo) return;
		const hm = hermesModelSelection($models as never, $config?.hermes_agent_model_ids);
		play('tap');
		void dispatchFromPort(
			{ to: 'chat', text, models: hm ? [hm] : [], ownerId: $user?.id },
			{ go: $portGo }
		);
	}

	const day = dayKey();
	const twist: MutatorId[] = shuffle(mutators, seeded(hash(`twist.${day}`))).slice(0, 2).map((m) => m.id);

	$: pilot = Math.min(2, Math.max(0, Number($save.pref.pilot ?? 0)));
	let grade = Math.max(0, Math.min(grades.length - 1, Number($save.pref['fly.grade'] ?? 0)));
	$: all = grades.map((_, d) => chapters.map((_c, i) => num($save, starKey(d, i))));
	$: stars = all[grade];
	$: cleared = all[0].filter((n) => n > 0).length;
	$: open = Math.min(chapters.length - 1, cleared);
	/** a harder chapter opens once it has two stars one grade down */
	$: isOpen = (i: number) => (grade ? all[grade - 1][i] >= 2 : i <= open);
	let chosen = -1;
	$: first = grade ? Math.max(0, chapters.findIndex((_, i) => isOpen(i) && !stars[i])) : open;
	$: at = chosen >= 0 && isOpen(chosen) ? chosen : first;
	$: ready = isOpen(at);
	$: chapter = chapters[at];
	$: endlessOpen = cleared >= ENDLESS_AFTER;
	$: bonus = flightBonus(fleet, pilot) + levelOf($save, 'dock') * 0.02 + masterBonus($save, 'voyage');
	$: liveVoyage = voyageLiveOf($roster, pilot);
	$: gatewayCallsToday = Object.values($crewBook?.calls?.today ?? {}).reduce((sum, row) => sum + (row.n ?? 0), 0);
	$: contracts = unlockedVoyageContracts($todayCounts, $hermesBackgroundRuns.length, gatewayCallsToday);
	$: activeContract = contracts.find((c) => c.id === pickedContract) ?? contracts[0] ?? null;
	$: levels = fleet.tasks.map(pilotLevel);
	$: affordable = modules.some((m) => {
		const n = num($save, `mod.${m.id}`);
		return n < m.max && alloy >= moduleCost(m, n);
	});

	function fly(mode: Mode) {
		if (mode === 'chapter' && !ready) return play('no');
		const seed = mode === 'daily' ? hash(`daily.${day}`) : (Date.now() ^ (Math.random() * 1e9)) >>> 0;
		flight = {
			mode,
			chapter: at,
			seed,
			pilot,
			pilotLevel: levels[pilot],
			modules: Object.fromEntries(modules.map((m) => [m.id, num($save, `mod.${m.id}`)])),
			training: Object.fromEntries(weapons.map((w) => [w.id, num($save, `train.${w.id}`)])),
			arsenal: weapons.filter((w) => cleared >= w.after).map((w) => w.id),
			mutators: mode === 'daily' ? twist : [],
			grade: mode === 'chapter' ? grade : 0,
			liveRate: liveVoyage.rateBonus,
			liveHp: liveVoyage.hpBonus,
			contract: mode === 'daily' ? undefined : activeContract?.id
		};
		flightNo++;
		play('ult');
	}

	function onEnd(e: CustomEvent<{ won: boolean; stars: number; coins: number; score: number; run: Run }>) {
		const { won, stars: got, coins, score, run } = e.detail;
		change((s) => {
			earn(s, coins);
			add(s, 'fly.n');
			add(s, 'fly.kills', run.kills);
			addToday(s, 'run');
			addToday(s, 'kill', run.kills);
			if (run.bossKills) {
				add(s, 'fly.bosses', run.bossKills);
				addToday(s, 'boss', run.bossKills);
			}
			if (run.setup.mode === 'chapter' && won) atLeast(s, starKey(run.setup.grade ?? 0, run.setup.chapter), got);
			if (run.setup.mode === 'endless') {
				atLeast(s, 'endless.time', Math.floor(run.t));
				atLeast(s, 'endless.score', score);
			}
			if (run.setup.mode === 'daily') {
				addToday(s, 'daily');
				const best = s.day[day]?.['daily.score'] ?? 0;
				if (score > best) s.day[day] = { ...s.day[day], 'daily.score': score };
				atLeast(s, 'daily.best', score);
			}
		});
	}

	function upgrade(m: Module) {
		const n = num($save, `mod.${m.id}`);
		const price = moduleCost(m, n);
		if (n >= m.max || alloy < price) return play('no');
		change((s) => {
			add(s, 'alloy.out', price);
			atLeast(s, `mod.${m.id}`, n + 1);
		});
		play('level');
	}
	function train(w: Weapon) {
		const n = num($save, `train.${w.id}`);
		if (n >= TRAIN_MAX || !buy(trainCost(n), (s) => atLeast(s, `train.${w.id}`, n + 1))) return play('no');
		play('level');
	}
	const choosePilot = (i: number) => {
		play('tap', 1 + i * 0.12);
		change((s) => prefer(s, 'pilot', i));
	};
</script>

{#if flight}
	{#key flightNo}
		<Fly setup={flight} {bonus} on:end={onEnd} on:again={() => flight && fly(flight.mode)} on:leave={() => (flight = null)} />
	{/key}
{:else}
	<div class="menu" style:--wall={`url(${artUrl(tab === 'map' ? skyArt(chapter) : 'space-2')})`}>
		<div class="g-tabs">
			<button type="button" aria-pressed={tab === 'map'} on:click={() => (tab = 'map')}>出航</button>
			<button type="button" aria-pressed={tab === 'hangar'} on:click={() => (tab = 'hangar')}>机库{#if affordable}<i aria-label="有能升级的"></i>{/if}</button>
		</div>
		{#if tab === 'map'}
			<div class="grid">
				<section class="pilots" aria-label="选驾驶员">
					{#each crew as c, i}
						{@const pl = voyageLiveOf($roster, i)}
						<button type="button" class:is-on={pilot === i} aria-pressed={pilot === i} style:--tint={c.tint} on:click={() => choosePilot(i)}>
							{#if pl.rateBonus > 0}<span class="pilot-live" data-halo-voyage-pilot-live={i}>在岗 +{Math.round(pl.rateBonus * 100)}%</span>{/if}
							<img class="girl" src={artUrl(`pilot-${i}`)} alt="" />
							<img class="boat" src={artUrl(`ship-${i}`)} alt="" />
							<b>{c.name}</b><span class="g-tag">Lv.{levels[i]}</span>
						</button>
					{/each}
				</section>
				<section class="g-card brief">
					<p><b>大招「{pilots[pilot].ult}」</b>{pilots[pilot].ultNote}</p>
					<p><img src={artUrl(`icon-${pilots[pilot].weapon}`)} alt="" />开局带「{weapons.find((w) => w.id === pilots[pilot].weapon)?.name}」，{pilots[pilot].trait}</p>
					<small data-halo-voyage-live>
						等级来自 {crew[pilot].name} 真做完的 {fleet.tasks[pilot]} 件任务，伤害 +{Math.round(levels[pilot] * 1.5)}%{#if bonus > 0}；出勤、停机坪和远征等级让星币 +{Math.round(bonus * 100)}%{/if}{#if liveVoyage.reason}；{liveVoyage.reason}{/if}
					</small>
					{#if admin && $portGo}
						<div class="brief-ops" data-halo-voyage-ops>
							<button
								type="button"
								class="g-btn is-small is-sky"
								data-halo-voyage-dispatch={pilot}
								on:click={() => dispatchVoyage(PILOT_RUNNER_CMD[pilot])}
							>
								派 {crew[pilot].name} 跑真任务 ›
							</button>
							{#each recentTrips as trip (trip.id)}
								{@const label = (trip.title || trip.project || '近期远征').slice(0, 18)}
								<button
									type="button"
									class="g-btn is-small"
									data-halo-voyage-followup={trip.id}
									title={`预填跟进指令：${trip.title || trip.project}`}
									on:click={() => dispatchVoyage(`${PILOT_RUNNER_CMD[pilot]}继续跟进「${trip.title || trip.project}」：`)}
								>
									续派：{label} ›
								</button>
							{/each}
						</div>
					{/if}
				</section>

				{#if contracts.length}
					<section class="g-card contracts" data-halo-voyage-contracts>
						<div class="cap">
							<h3>今日真活航程契约</h3>
							<small>今天在 HaloWebUI 做过的真事可带进章节与无尽（每日异变公平模式不生效）</small>
						</div>
						<div class="con-list" role="group" aria-label="选择航程契约">
							{#each contracts as c (c.id)}
								<button
									type="button"
									aria-pressed={activeContract?.id === c.id}
									data-halo-voyage-contract={c.id}
									on:click={() => { pickedContract = c.id; play('tap'); }}
								>
									<img src={artUrl(c.art)} alt="" />
									<span><b>{c.name}</b><small>{c.note}</small></span>
								</button>
							{/each}
						</div>
					</section>
				{/if}

				<section class="g-card">
					<div class="tiers" role="group" aria-label="难度">
						{#each grades as t, d}
							<button type="button" aria-pressed={grade === d} style:--tint={t.color} on:click={() => { grade = d; chosen = -1; change((s) => prefer(s, 'fly.grade', d)); play('tap', 1 + d * 0.1); }}><b>{t.name}</b><small>★ {all[d].reduce((n, x) => n + x, 0)} / {chapters.length * 3}</small></button>
						{/each}
					</div>
					<ol class="path">
						{#each chapters as c, i}
							<li>
								<button type="button" class:is-on={at === i} disabled={!isOpen(i)} aria-label={`第 ${i + 1} 关 ${c.name}`} aria-pressed={at === i} style:--bg={`url(${artUrl(skyArt(c))})`} on:click={() => { chosen = i; play('tap'); }}>
									{isOpen(i) ? i + 1 : '?'}
								</button>
								<span aria-hidden="true">{#each [1, 2, 3] as n}<i class:is-on={stars[i] >= n}>★</i>{/each}</span>
							</li>
						{/each}
					</ol>
					<div class="go">
						<img src={artUrl(bossArt(chapter))} alt="" />
						<div>
							<h3>第 {at + 1} 关 · {chapter.name}</h3>
							<small>首领：{lordOf(chapter).name}。{lordOf(chapter).line}{grade ? ` 敌人强度 ×${grades[grade].mul}，星币 ×${grades[grade].pay}。` : ''}{ready ? '' : ' 上一档打到两星后开放。'}</small>
						</div>
						<button type="button" class="g-btn is-coral" disabled={!ready} on:click={() => fly('chapter')}>起飞</button>
					</div>
				</section>

				<section class="more">
					<div class="g-card">
						<h3>每日异变</h3>
						{#each twist as id}
							{@const m = mutators.find((one) => one.id === id)}
							<p><span class="g-tag">{m?.name}</span> {m?.note}</p>
						{/each}
						<small>今天最高 {today($save, 'daily.score').toLocaleString('en-US')} · 历史最高 {num($save, 'daily.best').toLocaleString('en-US')}</small>
						<button type="button" class="g-btn is-small is-sky" on:click={() => fly('daily')}>挑战</button>
					</div>
					<div class="g-card">
						<h3>无尽深空</h3>
						<p>每两分钟一个首领，看你能撑多久。</p>
						<small>{endlessOpen ? `最久 ${clockText(num($save, 'endless.time'))} · 最高 ${num($save, 'endless.score').toLocaleString('en-US')}` : `通过第 ${ENDLESS_AFTER} 关后开放`}</small>
						<button type="button" class="g-btn is-small is-sky" disabled={!endlessOpen} on:click={() => fly('endless')}>出发</button>
					</div>
				</section>
			</div>
		{:else}
			<div class="grid">
				<section class="g-card">
					<div class="cap"><h3>舰体改装</h3><small>用合金，AI 每做完一件真任务得 3 块</small></div>
					<div class="mods">
						{#each modules as m}
							{@const n = num($save, `mod.${m.id}`)}
							{@const price = moduleCost(m, n)}
							<div class="mod">
								<img src={artUrl(`icon-${m.icon}`)} alt="" />
								<div><b>{m.name}</b> <span class="g-tag">{n} / {m.max}</span><small>{m.effect(n)}{#if n < m.max && n > 0} → {m.effect(n + 1)}{/if}</small></div>
								{#if n >= m.max}<span class="full">满级</span>{:else}
									<button type="button" class="g-btn is-small is-mint" disabled={alloy < price} aria-label={`升级${m.name}，${price} 合金`} on:click={() => upgrade(m)}>
										<img src={artUrl('icon-alloy')} alt="" />{price}
									</button>
								{/if}
							</div>
						{/each}
					</div>
				</section>
				<section class="g-card">
					<div class="cap"><h3>武器训练</h3><small>用星币，前五级每级伤害 +8%，之后每级 +5%</small></div>
					<div class="mods">
						{#each weapons as w}
							{@const n = num($save, `train.${w.id}`)}
							{@const locked = cleared < w.after}
							<div class="mod" class:is-locked={locked}>
								<img src={artUrl(`icon-${w.id}`)} alt="" />
								<div>
									<b>{w.name}</b> <span class="g-tag">{n} / {TRAIN_MAX}</span>{#if n}<span class="g-tag">+{Math.round(trainOf(n) * 100)}%</span>{/if}
									<small>{locked ? `通过第 ${w.after} 关后会在升级里出现` : `${w.note}。满级 + ${chipOf(w.with).name} = ${w.evolved}`}</small>
								</div>
								{#if locked}<span class="full">未解锁</span>{:else if n >= TRAIN_MAX}<span class="full">满级</span>{:else}
									<button type="button" class="g-btn is-small is-gold" aria-label={`训练${w.name}，${trainCost(n)} 星币`} on:click={() => train(w)}>
										<img src={artUrl('icon-coin')} alt="" />{trainCost(n)}
									</button>
								{/if}
							</div>
						{/each}
					</div>
				</section>
				<section class="g-card" data-halo-voyage-synergy-guide>
					<div class="cap"><h3>双武器星轨共鸣</h3><small>同一局里同时拿到两件搭档武器即刻激活，升级选卡时会高亮提示</small></div>
					<div class="syn-grid">
						{#each VOYAGE_SYNERGIES as s (s.id)}
							<div class="syn-item" style:--syn={s.color}>
								<div class="syn-icons">
									<img src={artUrl(`icon-${s.pair[0]}`)} alt="" />
									<span>+</span>
									<img src={artUrl(`icon-${s.pair[1]}`)} alt="" />
									<b>{s.name}</b>
								</div>
								<small>{weaponOf(s.pair[0]).name} + {weaponOf(s.pair[1]).name}：{s.note}</small>
							</div>
						{/each}
					</div>
				</section>
				<p class="log">飞过 {num($save, 'fly.n')} 次 · 击落 {num($save, 'fly.kills').toLocaleString('en-US')} 只 · 打赢首领 {num($save, 'fly.bosses')} 个</p>
			</div>
		{/if}
	</div>
{/if}

<style>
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
	.menu {
		flex: 1;
		min-height: 0;
		overflow: auto;
		overscroll-behavior: contain;
		background: var(--wall) center / 620px;
	}
	.grid {
		display: grid;
		gap: 12px;
		padding: 12px;
	}
	.pilots {
		display: grid;
		grid-template-columns: repeat(3, 1fr);
		gap: 10px;
	}
	.pilots button {
		position: relative;
		display: flex;
		flex-wrap: wrap;
		align-content: flex-end;
		align-items: center;
		justify-content: center;
		gap: 2px 6px;
		height: 178px;
		padding: 0 4px 8px;
		overflow: hidden;
		border: 3px solid var(--ink);
		border-radius: 20px;
		background: linear-gradient(180deg, var(--tint), #fffdf8);
		color: var(--ink);
		cursor: pointer;
		opacity: 0.72;
	}
	.pilots button.is-on {
		border-width: 5px;
		box-shadow: 0 5px 0 var(--ink);
		opacity: 1;
	}
	.girl {
		position: absolute;
		top: 8px;
		left: 50%;
		height: 132px;
		transform: translateX(-50%);
	}
	.boat {
		position: absolute;
		right: 4px;
		bottom: 34px;
		width: 40px;
		transform: rotate(18deg);
	}
	.pilots b {
		position: relative;
		font-size: 15px;
		font-weight: 900;
	}
	.pilot-live {
		position: absolute;
		top: 6px;
		left: 6px;
		z-index: 1;
		padding: 1px 6px;
		border: 2px solid var(--ink);
		border-radius: 999px;
		background: #ffe48a;
		color: var(--ink);
		font-size: 10.5px;
		font-weight: 900;
		line-height: 1.3;
	}
	.pilots .g-tag {
		position: relative;
		background: #fff;
	}
	@media (max-width: 599px) {
		.pilots button {
			height: 186px;
		}
		.girl {
			height: 118px;
		}
		.boat {
			display: none;
		}
	}
	.brief p {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 2px 6px;
		margin: 0 0 4px;
	}
	.brief img {
		width: 26px;
	}
	.path {
		display: grid;
		grid-template-columns: repeat(6, 1fr);
		gap: 8px;
		margin: 0;
		padding: 0;
		list-style: none;
		text-align: center;
	}
	.path button {
		width: min(100%, 56px);
		aspect-ratio: 1;
		border: 3px solid var(--ink);
		border-radius: 50%;
		background: var(--bg) center / 160px;
		color: #fff;
		font-size: 18px;
		font-weight: 900;
		text-shadow: 0 2px 0 var(--ink), 1px 0 0 var(--ink), -1px 0 0 var(--ink);
		cursor: pointer;
	}
	.path button:disabled {
		filter: grayscale(0.8) brightness(0.75);
		font-size: 14px;
		cursor: not-allowed;
	}
	.path button.is-on {
		outline: 4px solid var(--gold);
	}
	.path span {
		display: block;
		font-size: 12px;
		line-height: 1.2;
	}
	.path i {
		color: #d5c9e2;
		font-style: normal;
	}
	.path i.is-on {
		color: #f2a51a;
	}
	.go {
		display: flex;
		align-items: center;
		gap: 12px;
		margin-top: 10px;
		padding-top: 10px;
		border-top: 3px dashed #cdbfe0;
	}
	.go img {
		width: 78px;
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
	.more {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
		gap: 12px;
	}
	.more p {
		margin: 5px 0;
	}
	.more .g-card {
		display: flex;
		flex-direction: column;
		align-items: flex-start;
	}
	.more .g-btn {
		margin: auto 0 4px auto;
	}
	.cap {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: 0 10px;
		margin-bottom: 6px;
	}
	.mods {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(300px, 100%), 1fr));
		gap: 10px 18px;
	}
	.mod {
		display: flex;
		align-items: center;
		gap: 10px;
		min-width: 0;
	}
	.mod.is-locked {
		opacity: 0.6;
	}
	.mod > img {
		width: 46px;
	}
	.mod > div {
		flex: 1;
		min-width: 0;
	}
	.mod small {
		display: block;
		line-height: 1.35;
	}
	.mod b {
		font-weight: 900;
	}
	.full {
		font-weight: 900;
	}
	.log {
		margin: 0;
		color: #fff;
		font-weight: 800;
		text-align: center;
		text-shadow: 0 1px 0 var(--ink);
	}
	.contracts {
		background: #eef7ff;
	}
	.con-list {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(210px, 100%), 1fr));
		gap: 8px;
	}
	.con-list button {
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
	.con-list button[aria-pressed='true'] {
		background: var(--gold);
		box-shadow: 0 3px 0 var(--ink);
	}
	.con-list img {
		width: 30px;
		height: 30px;
		flex: none;
		object-fit: contain;
	}
	.con-list b,
	.con-list small {
		display: block;
		line-height: 1.3;
	}
	.syn-grid {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(220px, 100%), 1fr));
		gap: 8px;
	}
	.syn-item {
		display: grid;
		gap: 4px;
		padding: 8px 10px;
		border: 2.5px solid var(--ink);
		border-radius: 14px;
		background: color-mix(in srgb, var(--syn) 15%, var(--paper));
	}
	.syn-icons {
		display: flex;
		align-items: center;
		gap: 5px;
		font-weight: 900;
	}
	.syn-icons img {
		width: 24px;
		height: 24px;
		object-fit: contain;
	}
	.brief-ops {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
		margin-top: 8px;
	}
	@media (max-width: 420px) {
		.path {
			grid-template-columns: repeat(4, 1fr);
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
