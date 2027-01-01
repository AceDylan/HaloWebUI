<script lang="ts">
	import { launch } from '$lib/components/orbit/launch';
	import { getPickedSuggestions } from '$lib/components/orbit/bingo';
	import { fightFolded, foldFight } from '$lib/components/orbit/fight-fold';
	import { playOn } from '$lib/components/orbit/on';
	import { pilotOf, reportHasCrate } from '$lib/components/orbit/pilots';
	import { onDestroy, onMount } from 'svelte';
	import type { HermesBackgroundRun } from '$lib/apis/hermes';
	import { chatId, hermesBackgroundRuns, user } from '$lib/stores';
	import { hermesHandoffRunners, hermesHandoffText } from '$lib/utils/hermes';
	import { describeBackgroundRun, quietMinutes, runnerModelLabel } from '$lib/utils/run-activity';
	import { backgroundRunnerLabel as runnerLabel } from '$lib/utils/runner-stop';
	import { endedRun, type EndedRun, type Messages, reportOf } from './run-ended';
	import { askRunner, composeCommand } from './runner-actions';
	import RunnerActions from './RunnerActions.svelte';

	// A reclaude / codex / agy runner this chat launched is still working: say
	// where it is, from its own progress reports, so nobody has to spend a
	// two-minute hermes turn asking "查看进度". With 游戏点缀 on it is a fight (orbit/Flight.svelte).

	/** the chat's messages: a run's report among them ends its fight */
	export let history: Messages = null;

	let now = Date.now() / 1000;
	let clock: ReturnType<typeof setInterval> | null = null;

	// the fight or the strip: one's choice, and the strip where a keyboard leaves no room
	const ROOM = 520;
	let cramped = false;
	// zoomed in, the same screen shows less of the page: that is no keyboard
	const measure = () => {
		const view = window.visualViewport;
		cramped = (view ? view.height * view.scale : (window.innerHeight ?? ROOM)) < ROOM;
	};

	onMount(() => {
		measure();
		window.visualViewport?.addEventListener('resize', measure);
		clock = setInterval(() => {
			now = Date.now() / 1000;
		}, 15000);
		return () => window.visualViewport?.removeEventListener('resize', measure);
	});
	onDestroy(() => {
		if (clock) clearInterval(clock);
	});

	// whose task is shown as a flight
	$: flies = (agent: string) => $playOn && !!$user?.id && pilotOf(agent) >= 0;
	$: runs = $hermesBackgroundRuns.filter((run) => run.chat_id === $chatId);
	$: first = runs.find((run) => flies(run.agent))?.run_id;

	// without it (still loading, or not to be had: an old page after an update) the strip is as before
	let Flight: typeof import('$lib/components/orbit/Flight.svelte').default | null = null;
	let BattleEnd: typeof import('$lib/components/orbit/BattleEnd.svelte').default | null = null;
	let asked = false;
	$: if (first && !asked) {
		asked = true;
		void import('$lib/components/orbit/Flight.svelte').then((m) => (Flight = m.default)).catch(() => {});
		void import('$lib/components/orbit/BattleEnd.svelte').then((m) => (BattleEnd = m.default)).catch(() => {});
	}

	const handTo = (runId: string) => (runner: string) => composeCommand(hermesHandoffText(runner, runId));

	// --- a run that was here and is over: its report says how it went ---
	let ended: EndedRun | null = null;
	let lastRuns: HermesBackgroundRun[] = [];
	let lastChat = '';
	$: follow(runs, $chatId);
	function follow(list: HermesBackgroundRun[], chat: string) {
		if (chat !== lastChat) ended = null;
		else ended = endedRun(lastRuns, list, ended);
		lastChat = chat;
		lastRuns = list;
	}
	$: report = ended && $playOn && $user?.id ? reportOf(history, ended.run) : null;
	// Not smooth: older messages get their real height on the way, and it would stop halfway. Once
	// more when they have settled.
	function seeReport(id: string) {
		const go = () => document.getElementById(`message-${id}`)?.scrollIntoView({ block: 'start' });
		go();
		setTimeout(go, 320);
	}

	// What the runner last reported: its own words ("在做：核对部署…"), or — a runner that
	// narrates nothing yet — its last tool call ("最近：Bash: npm test"), shown as code.
	const COMMAND_RE = /^[A-Za-z][\w.-]*(?:#\d+)?:\s/;
	const describeActivity = (text: string | null | undefined) => {
		const value = String(text ?? '').trim();
		const command = COMMAND_RE.test(value);
		return { text: command ? value : value.replace(/[`*]{1,3}/g, ''), command };
	};
</script>

{#each runs as run (run.run_id)}
	{@const quiet = quietMinutes(run, now)}
	{@const activity = describeActivity(run.last_activity)}
	{@const flying = Boolean(Flight) && flies(run.agent)}
	{@const big = flying && run.run_id === first && !$fightFolded && !cramped}
	<div
		class="mx-auto mb-2 flex w-full max-w-3xl items-center gap-3 text-xs {big
			? 'runner-fight'
			: 'halo-runner rounded-2xl px-3.5 py-2.5'}"
		class:is-quiet={quiet > 0}
		role={big ? undefined : 'status'}
		data-halo-background-runner={run.agent}
	>
		{#if flying}
			<svelte:component
				this={Flight}
				runId={run.run_id}
				agent={run.agent}
				step={run.step}
				{quiet}
				owner={$user?.id ?? ''}
				lastActivity={run.last_activity}
				onAsk={() => askRunner(run)}
				onNudge={() => composeCommand(`/${run.agent} 补充 先汇报一下当前卡在哪一步`)}
				handoffRunners={hermesHandoffRunners(run.agent)}
				onHandoff={handTo(run.run_id)}
				{big}
				beats={run.beats}
				startedAt={run.started_at}
				usual={run.usual}
				model={runnerModelLabel(run)}
				onFold={() => foldFight(true)}
			>
				<svelte:fragment slot="bar">
					{#if big}<RunnerActions {run} game />{/if}
				</svelte:fragment>
			</svelte:component>
		{/if}
		{#if !big}
		<span class="halo-runner__ring" aria-hidden="true"><span></span></span>
		<div class="halo-runner-info min-w-0 flex-1">
			<div class="flex min-w-0 items-baseline gap-1.5 tabular-nums">
				<span class="halo-runner__name font-display shrink-0">{runnerLabel(run.agent)}</span>
				<!-- on a phone it wraps: how long it usually takes is what one looks for -->
				<span class="min-w-0 text-gray-500 sm:truncate dark:text-gray-400" data-halo-background-runner-time
					>{describeBackgroundRun(run, now).split(' · ').slice(1).join(' · ') || '刚开始'}<span
						class="max-sm:hidden">{' · '}后台进行中，做完报告发到这里</span
					></span
				>
				{#if flying && run.run_id === first && !cramped}
					<button type="button" class="unfold" data-halo-battle-unfold title="展开成战斗画面" on:click={() => foldFight(false)}>展开战斗</button>
				{/if}
			</div>
			<div class="mt-0.5 break-words text-xs text-gray-700 dark:text-gray-200" data-runner-model>
				{runnerModelLabel(run)}
			</div>
			{#if quiet}
				<div
					class="mt-0.5 text-2xs text-amber-700 dark:text-amber-300"
					data-halo-background-runner-quiet
				>
					已经 {quiet} 分钟没有新进度，可能卡住了；需要时可以停止它
				</div>
			{:else if activity.text}
				<div
					class="mt-0.5 truncate text-2xs text-gray-500 dark:text-gray-400 {activity.command
						? 'font-mono'
						: ''}"
					title={run.last_activity}
				>
					{activity.command ? '最近' : '在做'}：{activity.text}
				</div>
			{/if}
		</div>
		<div class="runner-actions flex min-w-0 flex-wrap items-center justify-end gap-1">
			{#if !flying}<!-- the flight's sky opens it otherwise -->
				<button
					type="button"
					class="halo-runner__stop inline-flex shrink-0 items-center gap-1 rounded-full px-3 py-1 text-xs font-medium text-teal-700 transition max-sm:px-3.5 max-sm:py-2 dark:text-teal-300"
					data-halo-background-runner-port={run.run_id}
					title="等 AI 干活时去玩一会儿，做完会在里面提醒你"
					aria-label="打开星港小游戏"
					on:click={() => launch('port')}
				>
					<svg class="size-3.5" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
						<path d="M10 3.200c2.300 1.700 3.300 4.300 3.100 7.300l1.900 2.400-3 .600h-4l-3-.600 1.900-2.400C6.700 7.500 7.700 4.900 10 3.200Zm-1.500 12.300L10 17l1.500-1.500" stroke-linecap="round" stroke-linejoin="round" />
						<circle cx="10" cy="8.300" r="1.300" fill="currentColor" stroke="none" />
					</svg>
					<span>星港</span>
				</button>
			{/if}
			<RunnerActions {run} />
		</div>
		{/if}
		{#if $playOn && $user?.id && (getPickedSuggestions($chatId, { startedAt: run.started_at })?.titles.length ?? 0) >= 2}
			<div class="runner-bingo">
				{#await import('$lib/components/orbit/TaskBingo.svelte') then { default: TaskBingo }}
					<TaskBingo
						runId={run.run_id}
						agent={run.agent}
						chatId={$chatId}
						owner={$user.id}
						liveActivity={run.last_activity ?? ''}
						startedAt={run.started_at}
						live={true}
					/>
				{:catch}<!-- an old page after an update -->{/await}
			</div>
		{/if}
	</div>
{/each}

{#if ended && report && BattleEnd}
	{@const { run, big } = ended}
	<div class="mx-auto mb-2 w-full max-w-3xl">
		{#key run.run_id}
			<svelte:component
				this={BattleEnd}
				runId={run.run_id}
				agent={run.agent}
				steps={run.step ?? 0}
				seconds={run.started_at ? Math.max(0, report.at - run.started_at) : 0}
				won={report.won}
				at={report.at}
				owner={$user?.id ?? ''}
				crated={report.won && $user?.role === 'admin' && reportHasCrate(run.agent, report.at)}
				scene={big && !$fightFolded && !cramped}
				onReport={() => seeReport(report?.id ?? '')}
				on:close={() => (ended = null)}
			/>
		{/key}
	</div>
{/if}

<style>
	.halo-runner {
		flex-wrap: wrap;
		row-gap: 0.375rem;
	}
	.halo-runner-info {
		flex-basis: min(19rem, calc(100% - 2rem));
		overflow-wrap: anywhere;
	}
	.runner-actions {
		margin-left: auto;
	}
	.runner-fight {
		flex-wrap: wrap;
		row-gap: 0.375rem;
	}
	.runner-bingo {
		flex: 1 0 100%;
		min-width: 0;
	}
	.runner-bingo:empty {
		display: none;
	}
	.unfold {
		flex: none;
		min-height: 32px;
		margin: -8px 0 -8px auto;
		padding: 0 10px;
		border-radius: 999px;
		background: #ffc83d;
		color: #2a1440;
		font-size: 11.5px;
		font-weight: 700;
	}
	/* The Fold's inner screen is wider than max-sm and still tapped. */
	@media (hover: none) and (pointer: coarse) {
		.halo-runner__stop {
			min-height: 2.25rem;
		}
	}
	@media (prefers-reduced-motion: reduce), (max-width: 767px), (hover: none) and (pointer: coarse) {
		.halo-runner .halo-runner__ring::before,
		.halo-runner .halo-runner__ring > span {
			animation: none;
		}
	}
</style>
