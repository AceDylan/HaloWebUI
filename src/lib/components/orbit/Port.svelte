<script lang="ts">
	import type { RunnerVoyage } from '$lib/apis/hermes';
	import { artUrl } from './art';
	import {
		CRATES_KEPT,
		crateNames,
		cratesOf,
		crew,
		lootOf,
		MISSION_ALL_COINS,
		MISSION_COINS,
		missionDone,
		missionsOf,
		missionStreak,
		nextLevelAt,
		pilotLevel,
		ranks,
		type Crate,
		type Fleet,
		type Loot
	} from './orbit';
	import { dayKey } from './rand';
	import { add, addToday, atLeast, change, earn, num, save, today } from './save';
	import { buzz, play } from './sfx';
	import { species } from './fishing-data';
	import type { Place } from './ui';

	export let voyages: RunnerVoyage[];
	export let fleet: Fleet;
	export let go: (place: Place) => void;

	let line = crew[2].lines[0];
	let talker = 2;
	let opened: { crate: Crate; loot: Loot } | null = null;
	let bulk: { count: number; loot: Loot } | null = null;

	const day = dayKey();
	const missions = missionsOf(day);

	$: crates = cratesOf(voyages, num($save, 'crate.at'));
	$: streak = missionStreak($save);
	$: claimed = missions.map((_, i) => today($save, `mission.${i}`) > 0);
	$: allDone = today($save, 'mission.all') > 0;
	$: next = ranks[fleet.rank + 1];
	$: cleared = Object.entries($save.n).filter(([k, v]) => k.startsWith('star.') && v > 0).length;
	$: caught = species.filter((s) => num($save, `fish.${s.id}`) > 0).length;
	$: stackLevel = num($save, 'stack.level') + 1;

	function talk(i: number) {
		talker = i;
		const lines = crew[i].lines;
		line = lines[(lines.indexOf(line) + 1) % lines.length];
		play('tap', 1 + i * 0.12);
	}

	function bring(list: Crate[]): Loot {
		const sum: Loot = { coins: 0, shrimp: 0, candy: 0 };
		change((s) => {
			for (const crate of list) {
				const loot = lootOf(crate);
				sum.coins += loot.coins;
				sum.shrimp += loot.shrimp;
				sum.candy += loot.candy;
				atLeast(s, 'crate.at', crate.at);
				add(s, 'crate.n');
				addToday(s, 'crate');
			}
			earn(s, sum.coins);
			add(s, 'shrimp.in', sum.shrimp);
			add(s, 'candy.in', sum.candy);
		});
		play('chest');
		buzz(40);
		return sum;
	}
	function openOne() {
		const crate = crates[0];
		if (!crate) return;
		bulk = null;
		opened = { crate, loot: bring([crate]) };
	}
	function openAll() {
		const list = crates;
		opened = null;
		bulk = { count: list.length, loot: bring(list) };
	}

	function claim(i: number) {
		if (claimed[i] || !missionDone($save, missions[i])) return;
		change((s) => {
			addToday(s, `mission.${i}`);
			earn(s, MISSION_COINS);
			if (missions.every((_, j) => (s.day[day]?.[`mission.${j}`] ?? 0) > 0)) {
				addToday(s, 'mission.all');
				add(s, 'mission.days');
				earn(s, MISSION_ALL_COINS);
				add(s, 'candy.in');
			}
		});
		play('coin');
		buzz(30);
	}
	const placeOf = { voyage: 'voyage', fishing: 'fishing', treasure: 'treasure' } as const;
</script>

<div class="g-roll">
<section class="hero">
	<img class="scene" src={artUrl('port')} alt="星港：Claude、Codex 和 AGY 站在码头上" draggable="false" />
	<div class="say" aria-live="polite"><b>{crew[talker].name}</b>{line}</div>
	<span class="rank"><img src={artUrl('icon-cup')} alt="" />{ranks[fleet.rank][1]}</span>
</section>

<div class="wrap">
	<nav class="games" aria-label="去哪玩">
		<button type="button" style:--bg={`url(${artUrl('space-2')})`} on:click={() => go('voyage')}>
			<img src={artUrl('ship-0')} alt="" />
			<span><b>星际远征</b><small>{cleared ? `已通 ${cleared} / 12 关` : '割草、升级、打首领'}</small></span>
		</button>
		<button type="button" style:--bg={`url(${artUrl('sea-0')})`} on:click={() => go('fishing')}>
			<img src={artUrl('fish-bluefin')} alt="" />
			<span><b>星海垂钓</b><small>图鉴 {caught} / {species.length}</small></span>
		</button>
		<button type="button" style:--bg={`url(${artUrl('cave')})`} on:click={() => go('treasure')}>
			<img src={artUrl('icon-chest-open')} alt="" />
			<span><b>图库寻宝</b><small>叠叠乐第 {stackLevel} 关</small></span>
		</button>
	</nav>

	<div class="two">
		<section class="g-card">
			<div class="head">
				<h3>今日三件事</h3>
				<span class="g-tag">{streak ? `连着 ${streak} 天` : '全做完再得一颗星糖'}</span>
			</div>
			{#each missions as m, i}
				{@const done = missionDone($save, m)}
				<div class="mission" class:is-claimed={claimed[i]}>
					<div>
						<b>{m.text}</b>
						<div class="g-bar"><i style:width={`${Math.min(100, (today($save, m.key) / m.need) * 100)}%`}></i></div>
					</div>
					{#if claimed[i]}
						<span class="got">领了</span>
					{:else if done}
						<button type="button" class="g-btn is-small is-gold" on:click={() => claim(i)}>
							<img src={artUrl('icon-coin')} alt="星币" />{MISSION_COINS}
						</button>
					{:else}
						<button type="button" class="g-btn is-small" on:click={() => go(placeOf[m.game])}>去做</button>
					{/if}
				</div>
			{/each}
			{#if allDone}<p class="fin">今天三件都做完了，多得 {MISSION_ALL_COINS} 星币和一颗星糖。</p>{/if}
		</section>

		<section class="g-card pier">
			<div class="head">
				<h3>码头补给箱</h3>
				<span class="g-tag">{crates.length} / {CRATES_KEPT}</span>
			</div>
			{#if crates.length}
				<div class="stack" aria-hidden="true">
					{#each crates.slice(0, 5) as crate, i (crate.id)}
						<img src={artUrl('icon-crate')} alt="" style:--i={i} style:--s={0.8 + crate.size * 0.16} />
					{/each}
				</div>
				<p><b>{crew[crates[0].who].name}</b> 带回来的{crateNames[crates[0].size]}<br /><small class="title">{crates[0].title}</small></p>
				<div class="acts">
					<button type="button" class="g-btn is-gold" on:click={openOne}>打开</button>
					{#if crates.length > 1}<button type="button" class="g-btn" on:click={openAll}>全部打开</button>{/if}
				</div>
			{:else}
				<img class="empty" src={artUrl('icon-chest')} alt="" />
				<p>码头空了。AI 每做完一件真任务，就会送来一个箱子，干得越久箱子越大。</p>
			{/if}
		</section>
	</div>

	<section class="crew" aria-label="船员">
		{#each crew as c, i}
			{@const n = fleet.tasks[i]}
			{@const lv = pilotLevel(n)}
			<button type="button" class="g-card" style:--tint={c.tint} on:click={() => talk(i)}>
				<img src={artUrl(`face-${i}`)} alt={c.name} />
				<span class="who">
					<b>{c.name}</b><small>{c.role}</small>
				</span>
				<span class="lv">
					<span class="g-tag">Lv.{lv}</span>
					<span class="g-bar"><i style:width={`${((n - (lv - 1) ** 2) / (lv ** 2 - (lv - 1) ** 2)) * 100}%`} style:background={c.color}></i></span>
				</span>
				<small>{n} 件任务 · 今天 {fleet.today[i]} 件 · 再 {nextLevelAt(n) - n} 件升级</small>
			</button>
		{/each}
	</section>
	<p class="foot">
		共完成 {fleet.total} 件真任务{#if next} · 再 {next[0] - fleet.total} 件升为「{next[1]}」{/if}
	</p>
</div>
</div>

{#if opened || bulk}
	{@const loot = opened ? opened.loot : bulk?.loot}
	<div class="g-veil">
		<div class="g-sheet" role="dialog" aria-label="补给箱">
			<img class="prize" src={artUrl('icon-chest-open')} alt="" />
			{#if opened}
				<h3>{crew[opened.crate.who].name} 的{crateNames[opened.crate.size]}</h3>
				<p class="title">{opened.crate.title}</p>
			{:else}
				<h3>打开了 {bulk?.count} 个补给箱</h3>
			{/if}
			{#if loot}
				<div class="loot">
					<span><img src={artUrl('icon-coin')} alt="星币" />+{loot.coins}</span>
					{#if loot.shrimp}<span><img src={artUrl('icon-shrimp')} alt="蓝虾饵" />+{loot.shrimp}</span>{/if}
					{#if loot.candy}<span><img src={artUrl('icon-candy')} alt="星糖" />+{loot.candy}</span>{/if}
				</div>
			{/if}
			<div class="g-acts">
				{#if opened && crates.length}
					<button type="button" class="g-btn is-gold" on:click={openOne}>再开一个（还有 {crates.length}）</button>
				{/if}
				<button type="button" class="g-btn" on:click={() => (opened = bulk = null)}>收下</button>
			</div>
		</div>
	</div>
{/if}

<style>
	.hero {
		position: relative;
		border-bottom: 3px solid var(--ink);
	}
	.scene {
		display: block;
		width: 100%;
		height: clamp(190px, 34dvh, 300px);
		object-fit: cover;
		object-position: 50% 62%;
	}
	.say {
		position: absolute;
		top: 12px;
		left: 12px;
		max-width: min(320px, 62%);
		padding: 7px 12px;
		border: 3px solid var(--ink);
		border-radius: 16px 16px 16px 4px;
		background: var(--paper);
		font-weight: 650;
	}
	.say b {
		display: block;
		font-size: 12px;
	}
	.rank {
		position: absolute;
		top: 12px;
		right: 12px;
		display: inline-flex;
		align-items: center;
		gap: 5px;
		padding: 3px 12px 3px 5px;
		border: 3px solid var(--ink);
		border-radius: 999px;
		background: var(--gold);
		font-weight: 900;
	}
	.rank img {
		width: 24px;
	}
	.wrap {
		display: grid;
		gap: 14px;
		padding: 14px;
	}
	.games {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
		gap: 12px;
	}
	.games button {
		position: relative;
		display: flex;
		align-items: center;
		gap: 10px;
		min-height: 92px;
		padding: 10px 14px;
		border: 3px solid var(--ink);
		border-radius: 20px;
		background: var(--bg) center / cover;
		box-shadow: 0 5px 0 var(--ink);
		color: var(--ink);
		text-align: left;
		cursor: pointer;
		transition: transform 0.06s, box-shadow 0.06s;
	}
	.games button:active {
		transform: translateY(4px);
		box-shadow: 0 1px 0 var(--ink);
	}
	.games img {
		width: 70px;
		height: 70px;
		object-fit: contain;
	}
	.games span {
		padding: 5px 12px;
		border: 3px solid var(--ink);
		border-radius: 14px;
		background: var(--paper);
	}
	.games b {
		display: block;
		font-size: 17px;
		font-weight: 900;
		line-height: 1.3;
	}
	.two {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(300px, 100%), 1fr));
		gap: 14px;
	}
	.head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		margin-bottom: 8px;
	}
	h3 {
		margin: 0;
		font-size: 16px;
		font-weight: 900;
	}
	.mission {
		display: flex;
		align-items: center;
		gap: 12px;
		padding: 7px 0;
	}
	.mission > div {
		flex: 1;
		min-width: 0;
	}
	.mission b {
		display: block;
		margin-bottom: 3px;
	}
	.mission.is-claimed {
		opacity: 0.55;
	}
	.got,
	.fin {
		font-weight: 800;
	}
	.fin {
		margin: 6px 0 0;
	}
	.pier {
		text-align: center;
	}
	.pier p {
		margin: 4px 0 8px;
	}
	.stack {
		display: flex;
		justify-content: center;
		height: 74px;
	}
	.stack img {
		width: 74px;
		height: 74px;
		margin: 0 -9px;
		object-fit: contain;
		transform: rotate(calc((var(--i) - 2) * 5deg)) scale(var(--s));
	}
	.empty {
		display: block;
		width: 70px;
		margin: auto;
	}
	.title {
		display: -webkit-box;
		overflow: hidden;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 2;
	}
	.acts {
		display: flex;
		justify-content: center;
		gap: 10px;
		padding-bottom: 4px;
	}
	.crew {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));
		gap: 12px;
	}
	.crew button {
		display: grid;
		grid-template-columns: 62px 1fr;
		gap: 4px 10px;
		align-items: center;
		background: var(--tint);
		color: var(--ink);
		text-align: left;
		cursor: pointer;
	}
	.crew img {
		grid-row: span 2;
		width: 62px;
		height: 62px;
		border: 3px solid var(--ink);
		border-radius: 18px;
		object-fit: cover;
	}
	.who {
		display: flex;
		align-items: baseline;
		gap: 6px;
	}
	.lv {
		display: flex;
		align-items: center;
		gap: 6px;
	}
	.lv .g-tag {
		background: var(--paper);
	}
	.lv .g-bar {
		flex: 1;
	}
	.who b {
		font-size: 15px;
		font-weight: 900;
	}
	.crew button > small {
		grid-column: 1 / -1;
	}
	.foot {
		margin: 0;
		text-align: center;
		font-weight: 700;
	}
	.prize {
		width: 130px;
		margin: -50px auto 0;
		display: block;
	}
	.loot {
		display: flex;
		justify-content: center;
		gap: 12px;
		margin-top: 10px;
	}
	.loot span {
		display: grid;
		justify-items: center;
		min-width: 74px;
		padding: 6px 10px;
		border: 3px solid var(--ink);
		border-radius: 16px;
		background: var(--paper);
		font-weight: 900;
	}
	.loot img {
		width: 42px;
	}
</style>
