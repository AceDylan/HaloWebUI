<script lang="ts">
	// 今日三件事 on the page of a new chat: two things to do in HaloWebUI and a game. One line until
	// it is opened.
	import { onMount } from 'svelte';
	import { slide } from 'svelte/transition';
	import { artUrl } from './art';
	import { launch } from './launch';
	import {
		claimMissionStreakMilestone,
		missionStreakMilestonesOf,
		type MissionStreakMilestone
	} from './mission-streak';
	import { MISSION_ALL_COINS, MISSION_COINS, missionDone, missionFar, missionMark, missionsNow, missionStreak, takeMission, type Mission } from './orbit';
	import { dayKey } from './rand';
	import { offerVideoDay, offerWaiting } from './review-day';
	import { askErrand } from './ui';
	import { change, closeSave, openSave, save, today } from './save';
	import { buzz, play, setMuted } from './sfx';
	import { loadToday, startMission, todayCounts } from './today';
	import { calm } from './ui';

	export let owner: string;
	export let tasks = false;

	const OPEN_KEY = 'halo.today.open';
	let ready = false;
	let wide = localStorage.getItem(OPEN_KEY) === '1';
	let day = dayKey();

	$: missions = missionsNow($save, day, tasks);
	$: done = missions.map((m) => missionDone($save, m, $todayCounts));
	$: claimed = missions.map((_, i) => today($save, missionMark(i)) > 0);
	$: count = missions.filter((_, i) => done[i] || claimed[i]).length;
	$: waiting = missions.filter((_, i) => done[i] && !claimed[i]).length;
	$: next = missions.find((_, i) => !done[i] && !claimed[i]);
	$: streak = missionStreak($save);
	$: streakMilestones = missionStreakMilestonesOf($save, streak);
	$: readyStreakMilestone = streakMilestones.find((m) => m.done && !m.claimed)?.milestone ?? null;
	$: nextStreakMilestone = streakMilestones.find((m) => !m.done)?.milestone ?? null;

	const look = () => {
		if (document.hidden) return;
		day = dayKey();
		void loadToday(60_000).then(offer);
	};
	const offer = async () => {
		await offerWaiting(tasks);
		await offerVideoDay(tasks);
	};
	onMount(() => {
		void Promise.all([openSave(owner), loadToday(20_000)]).finally(() => {
			ready = true;
			void offer();
		});
		document.addEventListener('visibilitychange', look);
		return () => {
			document.removeEventListener('visibilitychange', look);
			closeSave(owner);
		};
	});

	function toggle() {
		wide = !wide;
		localStorage.setItem(OPEN_KEY, wide ? '1' : '0');
	}
	function claim() {
		setMuted($save.pref.mute === true);
		change((s) => missions.forEach((_, i) => done[i] && takeMission(s, i)));
		play('coin');
		buzz(30);
	}
	function claimStreak(m: MissionStreakMilestone) {
		let ok = false;
		change((s) => {
			ok = claimMissionStreakMilestone(s, m, streak);
		});
		if (!ok) return;
		setMuted($save.pref.mute === true);
		play('win');
		buzz(35);
	}
	const go = (m: Mission) => {
		if (!m.errand) return m.game ? launch(m.game) : startMission(m);
		askErrand.set(true);
		void launch('port');
	};
</script>

{#if ready}
	<section class="today" aria-label="今日三件事" data-halo-today>
		<div class="line">
			<button type="button" class="head" aria-expanded={wide} on:click={toggle}>
				<span class="icons" aria-hidden="true">
					{#each missions as m, i}<img src={artUrl(m.icon)} alt="" class:is-done={done[i] || claimed[i]} />{/each}
				</span>
				<span class="text">
					<b>今日三件事 {count}/3</b>
					<small>{next ? next.text : claimed.every(Boolean) ? (streak > 1 ? `都做完了，连着 ${streak} 天` : '都做完了，明天换一批') : '都做完了，来领星币'}</small>
				</span>
				<svg viewBox="0 0 20 20" class:is-wide={wide} aria-hidden="true"><path d="m5.500 8 4.500 4.500L14.500 8" /></svg>
			</button>
			{#if waiting}
				<button type="button" class="claim" on:click={claim}><img src={artUrl('icon-coin')} alt="" />领 {waiting * MISSION_COINS}</button>
			{/if}
			{#if readyStreakMilestone}
				<button
					type="button"
					class="streak-claim"
					data-halo-today-streak-claim={readyStreakMilestone.id}
					on:click={() => readyStreakMilestone && claimStreak(readyStreakMilestone)}
				>
					连签奖 +{readyStreakMilestone.coins}
				</button>
			{/if}
		</div>
		{#if wide}
			<ul transition:slide={{ duration: calm() ? 0 : 180 }}>
				{#each missions as m, i}
					<li class:is-done={done[i] || claimed[i]}>
						<img src={artUrl(m.icon)} alt="" />
						<span class="text"><b>{m.text}</b><small>{m.game ? `星港里的小游戏 · ${Math.min(m.need, missionFar($save, m, $todayCounts))}/${m.need}` : m.how}</small></span>
						{#if claimed[i]}<span class="state">领了</span>
						{:else if done[i]}<span class="state">做完了</span>
						{:else}<button type="button" on:click={() => go(m)}>去做</button>{/if}
					</li>
				{/each}
				<li class="foot">
					<span>
						每件 {MISSION_COINS} 星币，三件都做完再得 {MISSION_ALL_COINS} 和一颗星糖；同一件多做不多得。
						{#if streak > 0 && nextStreakMilestone}
							<em class="streak-hint" data-halo-today-streak>当前连签 {streak}/{nextStreakMilestone.need} 天（满可领「{nextStreakMilestone.name}」+{nextStreakMilestone.coins}）</em>
						{/if}
					</span>
					<button type="button" class="foot-port" data-halo-today-port on:click={() => void launch('port')}>打开星港 ›</button>
				</li>
			</ul>
		{/if}
	</section>
{/if}

<style>
	.today {
		width: calc(100% - 20px);
		max-width: 48rem;
		margin: 8px auto 2px;
		border-radius: 16px;
		background: var(--sc-surface, var(--surface-base));
		box-shadow: inset 0 0 0 1px var(--surface-border);
		text-align: left;
	}
	:global(.dark) .today {
		background: rgba(255, 255, 255, 0.03);
	}
	.line {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 5px 10px 5px 6px;
	}
	.head {
		display: flex;
		flex: 1;
		align-items: center;
		gap: 10px;
		min-width: 0;
		min-height: 40px;
		padding: 0 4px;
		border-radius: 12px;
		text-align: left;
	}
	.icons {
		display: flex;
		flex: none;
	}
	.icons img {
		width: 28px;
		height: 28px;
		margin-right: -5px;
		object-fit: contain;
		opacity: 0.45;
	}
	.icons img.is-done {
		opacity: 1;
	}
	@media (max-width: 380px) {
		.icons {
			display: none;
		}
	}
	.text {
		flex: 1;
		min-width: 0;
	}
	b {
		display: block;
		font-size: 13px;
		font-weight: 600;
		line-height: 1.35;
		white-space: nowrap;
	}
	small {
		display: block;
		overflow: hidden;
		color: var(--color-gray-500);
		font-size: 11.5px;
		line-height: 1.4;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	svg {
		flex: none;
		width: 18px;
		height: 18px;
		fill: none;
		stroke: currentColor;
		stroke-width: 1.8;
		stroke-linecap: round;
		stroke-linejoin: round;
		opacity: 0.55;
		transition: transform 0.18s;
	}
	svg.is-wide {
		transform: rotate(180deg);
	}
	.claim {
		display: inline-flex;
		flex: none;
		align-items: center;
		gap: 4px;
		min-height: 36px;
		padding: 0 12px 0 6px;
		border-radius: 11px;
		background: #ffc83d;
		box-shadow: inset 0 0 0 2px #2a1440;
		color: #2a1440;
		font-size: 13px;
		font-weight: 700;
	}
	.claim img {
		width: 22px;
	}
	.streak-claim {
		flex: none;
		min-height: 34px;
		padding: 0 10px;
		border-radius: 11px;
		background: #46d39a;
		box-shadow: inset 0 0 0 2px #2a1440;
		color: #103224;
		font-size: 12px;
		font-weight: 800;
	}
	.streak-hint {
		display: block;
		margin-top: 2px;
		font-style: normal;
		font-weight: 650;
		color: var(--color-primary-600, #2563eb);
	}
	:global(.dark) .streak-hint {
		color: #93c5fd;
	}
	ul {
		margin: 0;
		padding: 2px 10px 8px;
		list-style: none;
	}
	li {
		display: flex;
		align-items: center;
		gap: 10px;
		min-height: 48px;
		border-top: 1px solid var(--surface-border);
	}
	li img {
		width: 32px;
		height: 32px;
		object-fit: contain;
	}
	li b {
		white-space: normal;
	}
	li.is-done .text {
		opacity: 0.55;
	}
	li small {
		white-space: normal;
	}
	li button {
		flex: none;
		min-height: 34px;
		padding: 0 14px;
		border-radius: 999px;
		box-shadow: inset 0 0 0 1px var(--surface-border-strong);
		font-size: 12.5px;
		font-weight: 600;
	}
	.state {
		flex: none;
		color: var(--color-gray-500);
		font-size: 12px;
	}
	li.foot {
		flex-wrap: wrap;
		justify-content: space-between;
		gap: 6px 10px;
		min-height: 0;
		padding-top: 7px;
		color: var(--color-gray-500);
		font-size: 11.5px;
	}
	.foot-port {
		min-height: 30px;
		padding: 0 11px;
		color: var(--color-gray-900);
		font-size: 11.5px;
	}
	:global(.dark) .foot-port {
		color: var(--color-gray-100);
	}
</style>
