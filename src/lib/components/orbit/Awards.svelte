<script lang="ts">
	import { artUrl } from './art';
	import { crew } from './orbit';
	import { weeks } from './records';
	import { change, save } from './save';
	import { buzz, play } from './sfx';
	import { FLOWER_HEARTS, flowerOf, giveFlower, takeWeek, WEEKS_FROM, weekCoins, weeksWaiting, weekTaken } from './weeks';
	import {
		claimSeasonMilestone,
		seasonMilestonesOf,
		seasonOfPrizes,
		seasonSummaryOf,
		takeAllWaitingWeeks,
		type SeasonMilestone
	} from './weeks-season';

	/** how many weeks back one can look */
	const SHOWN = 12;
	let picked = '';
	let batchNotice = '';
	$: list = $weeks.filter((w) => w.total > 0).slice(-SHOWN);
	$: waiting = weeksWaiting($save, $weeks);
	// the oldest with a prize first, else the latest
	$: week = list.find((w) => w.key === picked) ?? list.find((w) => w.key === waiting[0]?.key) ?? list[list.length - 1];
	$: flower = week ? flowerOf($save, week.key) : -1;
	$: prized = !!week && week.key >= WEEKS_FROM;
	$: season = seasonSummaryOf($weeks);
	$: prizes = seasonOfPrizes($weeks);
	$: milestones = seasonMilestonesOf($save, prizes);

	/** second, first, third: as they stand on the stage */
	const steps = [1, 0, 2];

	function take() {
		if (!week) return;
		picked = week.key;
		batchNotice = '';
		change((s) => takeWeek(s, week));
		play('win');
		buzz(60);
	}
	function takeAll() {
		if (waiting.length < 2) return;
		let res = { count: 0, coins: 0, candy: 0 };
		change((s) => {
			res = takeAllWaitingWeeks(s, $weeks);
		});
		if (!res.count) return;
		batchNotice = `一次领完 ${res.count} 周：+${res.coins} 星币${res.candy ? `，+${res.candy} 星糖` : ''}`;
		play('win');
		buzz(70);
	}
	function claimMilestone(m: SeasonMilestone) {
		let ok = false;
		change((s) => {
			ok = claimSeasonMilestone(s, m, prizes);
		});
		if (!ok) return;
		batchNotice = `达成「${m.name}」：+${m.coins} 星币 · +${m.candy} 星糖 · +${m.shards} 碎片`;
		play('win');
		buzz(60);
	}
	function give(who: number) {
		if (!week) return;
		picked = week.key;
		change((s) => giveFlower(s, week.key, who));
		play('bell');
	}
</script>

{#if week}
	<section class="stage" style:background-image={`url(${artUrl('stage')})`} aria-label={`${week.dates} 的颁奖台`}>
		<h3>{week.dates} 颁奖</h3>
		<div class="podium">
			{#each steps as place}
				{@const who = week.order[place]}
				<div class="stand is-{place}" class:is-away={!week.by[who]}>
					<img src={artUrl(`pilot-${who}`)} alt={crew[who].name} />
					<span class="block"><b>{place + 1}</b><small>{week.by[who] ? `${week.by[who]} 件` : '休假'}</small></span>
				</div>
			{/each}
		</div>
	</section>
	<div class="wrap">
		<p class="sum">
			<b>{week.total} 件任务，一共飞了 {week.hours} 小时</b>
			{#if week.change !== null}<span class="g-tag">{week.change > 0 ? `比前一周多 ${week.change}` : week.change < 0 ? `比前一周少 ${-week.change}` : '和前一周一样多'}</span>{/if}
		</p>
		{#if week.records.length}
			<section class="g-card records">
				<img src={artUrl('icon-cup')} alt="" />
				<div><b>破纪录了</b>{#each week.records as record}<span>{record}</span>{/each}</div>
			</section>
		{/if}
		<div class="awards">
			{#each week.order as who (who)}
				{@const award = week.awards[who]}
				<section class="g-card" style:--tint={crew[who].tint}>
					<b>{award.name}</b>
					<span>{crew[who].name}</span>
					<small>{award.text}</small>
				</section>
			{/each}
		</div>
		{#if prized}
			<div class="acts">
				{#if weekTaken($save, week.key)}
					<span class="done">奖领过了</span>
				{:else}
					<button type="button" class="g-btn is-gold" on:click={take}><img src={artUrl('icon-coin')} alt="" />领奖 {weekCoins(week)}</button>
				{/if}
				{#if waiting.length >= 2}
					<button type="button" class="g-btn is-small is-sky" data-halo-awards-take-all on:click={takeAll}>一键全领（{waiting.length} 周）</button>
				{/if}
				{#if flower >= 0}
					<span class="done"><img src={artUrl('deco-tulip')} alt="" />这周的花给了 {crew[flower].name}，好感 +{FLOWER_HEARTS}</span>
				{:else}
					<span class="flower">
						<img src={artUrl('deco-tulip')} alt="" />献一枝花给
						{#each week.order.filter((who) => week.by[who]) as who (who)}<button type="button" class="g-btn is-small" on:click={() => give(who)}>{crew[who].name}</button>{/each}
					</span>
				{/if}
			</div>
		{/if}
		{#if batchNotice}<p class="season-note" role="status">{batchNotice}</p>{/if}
		{#if season.activeWeeks > 0}
			<section class="g-card season" data-halo-awards-season>
				<div class="season-head">
					<b>赛季总榜 · {season.activeWeeks} 周</b>
					<small>连勤 {season.activeStreak} 周 · 共 {season.totalTasks} 件 · 破纪录 {season.totalRecords} 次</small>
				</div>
				<div class="crowns">
					{#each [0, 1, 2] as who (who)}
						<div class="crown-pill" style:--tint={crew[who].tint}>
							<b>{crew[who].name}</b>
							<span>{season.crowns[who]} 冠 · {season.byPilot[who]} 件</span>
						</div>
					{/each}
				</div>
				{#if prizes.activeWeeks < season.activeWeeks}<small class="ms-from">下面的里程碑从开始颁奖的那周算起，已经 {prizes.activeWeeks} 周。</small>{/if}
				<div class="ms-row">
					{#each milestones as row (row.milestone.id)}
						<div class="ms-chip" class:is-ready={row.done && !row.claimed} class:is-done={row.claimed}>
							<span><b>{row.milestone.name}</b> <small>{row.have}/{row.milestone.need}</small></span>
							{#if row.claimed}
								<em>已领</em>
							{:else if row.done}
								<button type="button" class="g-btn is-small is-gold" data-halo-season-claim={row.milestone.id} on:click={() => claimMilestone(row.milestone)}>领 {row.milestone.coins}</button>
							{:else}
								<small>{row.milestone.desc}</small>
							{/if}
						</div>
					{/each}
				</div>
			</section>
		{/if}
		{#if list.length > 1}
			<nav aria-label="往期">
				{#each [...list].reverse() as one (one.key)}
					<button type="button" aria-pressed={one.key === week.key} on:click={() => { picked = one.key; play('tap'); }}>
						{one.dates}<small>{one.total} 件</small>{#if waiting.some((w) => w.key === one.key)}<i aria-label="有奖可领"></i>{/if}
					</button>
				{/each}
			</nav>
		{/if}
		<p class="foot">每周一零点结算上一周，领奖多久都不过期。</p>
	</div>
{:else}
	<div class="g-wait"><img src={artUrl('icon-cup')} alt="" /><span>第一次颁奖在下周一。</span></div>
{/if}

<style>
	.stage {
		position: relative;
		display: flex;
		flex-direction: column;
		align-items: center;
		height: clamp(290px, 48dvh, 400px);
		border-bottom: 3px solid var(--ink);
		background: center bottom / cover;
	}
	.stage h3 {
		margin: 12px 0 0;
		padding: 4px 18px;
		border: 3px solid var(--ink);
		border-radius: 99px;
		background: var(--gold);
		font-size: 16px;
		font-weight: 900;
	}
	.podium {
		display: flex;
		flex: 1;
		align-items: flex-end;
		gap: 6px;
		min-height: 0;
		padding-bottom: 12px;
	}
	.stand {
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: flex-end;
		width: clamp(96px, 29vw, 150px);
		height: 100%;
		min-height: 0;
	}
	.stand img {
		flex: 0 1 auto;
		min-height: 0;
		max-width: 100%;
		margin-bottom: -4px;
		object-fit: contain;
		object-position: bottom;
	}
	.stand.is-0 img {
		max-height: 190px;
	}
	.stand.is-1 img,
	.stand.is-2 img {
		max-height: 158px;
	}
	.stand.is-away img {
		opacity: 0.45;
	}
	.block {
		display: grid;
		flex: none;
		width: 100%;
		align-content: center;
		justify-items: center;
		border: 3px solid var(--ink);
		border-radius: 12px 12px 6px 6px;
		background: var(--b);
		line-height: 1.15;
	}
	.is-0 .block {
		--b: #ffc83d;
		height: 78px;
	}
	.is-1 .block {
		--b: #d5deea;
		height: 58px;
	}
	.is-2 .block {
		--b: #e9a878;
		height: 46px;
	}
	.block b {
		font-size: 19px;
		font-weight: 900;
	}
	.block small {
		color: var(--ink);
		font-weight: 800;
	}
	.is-2 .block {
		grid-auto-flow: column;
		justify-content: center;
		align-items: center;
		gap: 6px;
	}
	.wrap {
		display: grid;
		gap: 12px;
		padding: 14px;
	}
	.sum {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 4px 10px;
		margin: 0;
		font-size: 16px;
	}
	.sum b {
		font-weight: 900;
	}
	.records {
		display: flex;
		align-items: center;
		gap: 12px;
		background: #ffe9a8;
	}
	.records img {
		width: 46px;
		height: 46px;
		object-fit: contain;
	}
	.records b,
	.records span {
		display: block;
	}
	.records b {
		font-size: 15px;
		font-weight: 900;
	}
	.awards {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(98px, 1fr));
		gap: 9px;
	}
	.awards section {
		background: color-mix(in srgb, var(--tint) 55%, var(--paper));
		text-align: center;
	}
	.awards b {
		display: block;
		font-size: 16px;
		font-weight: 900;
	}
	.awards span {
		font-weight: 800;
	}
	.awards small {
		display: block;
		line-height: 1.4;
	}
	.acts {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 10px 16px;
	}
	.done,
	.flower {
		display: inline-flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 7px;
		font-weight: 800;
	}
	.done img,
	.flower img {
		width: 30px;
		height: 30px;
		object-fit: contain;
	}
	nav {
		display: flex;
		gap: 8px;
		padding: 6px 2px;
		overflow-x: auto;
		overscroll-behavior-x: contain;
	}
	nav button {
		position: relative;
		flex: none;
		padding: 5px 12px;
		border: 3px solid var(--ink);
		border-radius: 14px;
		background: var(--paper);
		color: var(--ink);
		font-weight: 850;
		white-space: nowrap;
		cursor: pointer;
	}
	nav button[aria-pressed='true'] {
		background: var(--gold);
	}
	nav small {
		display: block;
	}
	nav i {
		position: absolute;
		top: -5px;
		right: -3px;
		width: 14px;
		height: 14px;
		border: 2px solid var(--ink);
		border-radius: 50%;
		background: var(--coral);
	}
	.season {
		display: grid;
		gap: 8px;
		background: #fff9e8;
	}
	.season-head {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		justify-content: space-between;
		gap: 4px 10px;
	}
	.season-head b {
		font-size: 14.5px;
		font-weight: 900;
	}
	.ms-from {
		display: block;
		margin-top: 8px;
		opacity: 0.75;
	}
	.season-note {
		margin: 0;
		font-size: 13px;
		font-weight: 800;
		color: #0f766e;
	}
	.crowns {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: 6px;
	}
	.crown-pill {
		padding: 6px 8px;
		border: 2px solid var(--ink);
		border-radius: 11px;
		background: color-mix(in srgb, var(--tint) 45%, var(--paper));
		font-size: 12.5px;
	}
	.crown-pill b {
		display: block;
		font-weight: 900;
	}
	.ms-row {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
		gap: 6px;
	}
	.ms-chip {
		display: flex;
		flex-direction: column;
		gap: 4px;
		padding: 6px 8px;
		border: 2px dashed rgba(42, 20, 64, 0.35);
		border-radius: 11px;
		background: var(--paper);
		font-size: 12px;
	}
	.ms-chip.is-ready {
		border-style: solid;
		border-color: var(--ink);
		background: #ffe9a8;
	}
	.ms-chip.is-done {
		opacity: 0.72;
	}
	.ms-chip em {
		font-style: normal;
		font-weight: 800;
		color: #15803d;
	}
	.foot {
		margin: 0;
		color: var(--soft);
		font-size: 12.5px;
	}
</style>
