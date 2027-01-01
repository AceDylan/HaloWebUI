<script lang="ts">
	import { launch } from '$lib/components/orbit/launch';
	import { getPickedSuggestions } from '$lib/components/orbit/bingo';
	import { playOn } from '$lib/components/orbit/on';
	import { pilotOf } from '$lib/components/orbit/pilots';
	import { DropdownMenu } from 'bits-ui';
	import { onDestroy, onMount } from 'svelte';

	import Dropdown from '$lib/components/common/Dropdown.svelte';
	import { chatId, hermesBackgroundRuns, runnerSideChat, user } from '$lib/stores';
	import { hermesHandoffRunners, hermesHandoffText } from '$lib/utils/hermes';
	import { describeBackgroundRun, quietMinutes, runnerModelLabel } from '$lib/utils/run-activity';
	import { backgroundRunnerLabel as runnerLabel, createRunStopper } from '$lib/utils/runner-stop';
	import { flyAndScale } from '$lib/utils/transitions';

	// A reclaude / codex / agy runner this chat launched is still working: say
	// where it is, from its own progress reports, so nobody has to spend a
	// two-minute hermes turn asking "查看进度".
	let now = Date.now() / 1000;
	let clock: ReturnType<typeof setInterval> | null = null;

	// First press arms the button ("确认停止"), a second one within 5 s stops it.
	let armed: string | null = null;
	let stopping: string | null = null;
	const stopper = createRunStopper((state) => ({ armed, stopping } = state));
	const stop = stopper.press;

	// "补充": a requirement for a run that is still working; hermes keeps it for the run's next
	// round (gateway/runner_followups.py), so the run need not be stopped to say it.
	// "改": hermes stops this round and goes on at once in the same session with the new
	// requirement (gateway/runner_dispatch.py redirect_target), instead of 停止 then 继续.
	// "换人接手": hermes stops this run and starts the picked runner on its task, with the user's
	// words, its result and its log (gateway/runner_dispatch.py handoff_source).
	// All three only fill the input: nothing happens to the run until the message is sent.
	const compose = (command: string) =>
		window.dispatchEvent(
			new CustomEvent('chat:set-input', { detail: { prompt: `${command} `, before: true } })
		);
	let choosing: Record<string, boolean> = {};

	// "旁聊": questions about the run that it does not notice, beside the chat.
	const ask = ({ run_id, agent, chat_id }: { run_id: string; agent: string; chat_id: string }) =>
		runnerSideChat.update((open) => (open?.run_id === run_id ? null : { run_id, agent, chat_id }));

	onMount(() => {
		clock = setInterval(() => {
			now = Date.now() / 1000;
		}, 15000);
	});
	onDestroy(() => {
		if (clock) clearInterval(clock);
		stopper.dispose();
	});

	// whose task is shown as a flight (orbit/Flight.svelte)
	$: flies = (agent: string) => $playOn && !!$user?.id && pilotOf(agent) >= 0;
	$: runs = $hermesBackgroundRuns.filter((run) => run.chat_id === $chatId);
	$: activeBingoDraft = $playOn && $chatId ? getPickedSuggestions($chatId) : null;

	// What the runner last reported: its own words ("在做：核对部署…"), or — a runner that
	// narrates nothing yet — its last tool call ("最近：Bash: npm test"), shown as code.
	const COMMAND_RE = /^[A-Za-z][\w.-]*(?:#\d+)?:\s/;
	const describeActivity = (text: string | null | undefined) => {
		const value = String(text ?? '').trim();
		return { text: value, command: COMMAND_RE.test(value) };
	};
</script>

{#each runs as run (run.run_id)}
	{@const quiet = quietMinutes(run, now)}
	{@const activity = describeActivity(run.last_activity)}
	<div
		class="halo-runner mx-auto mb-2 flex w-full max-w-3xl items-center gap-3 rounded-2xl px-3.5 py-2.5 text-xs"
		class:is-quiet={quiet > 0}
		role="status"
		data-halo-background-runner={run.agent}
	>
		{#if flies(run.agent)}
			<!-- the task as a flight; without it (still loading, or not to be had) the strip is as before -->
			{#await import('$lib/components/orbit/Flight.svelte') then { default: Flight }}
				<Flight
					runId={run.run_id}
					agent={run.agent}
					step={run.step}
					{quiet}
					owner={$user?.id ?? ''}
					lastActivity={run.last_activity}
					onAsk={() => ask(run)}
					onNudge={() => compose(`/${run.agent} 补充 先汇报一下当前卡在哪一步`)}
					handoffRunners={hermesHandoffRunners(run.agent)}
					onHandoff={(runner) => compose(hermesHandoffText(runner, run.run_id))}
				/>
			{:catch}<!-- an old page after an update -->{/await}
		{/if}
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
			{#if activeBingoDraft && activeBingoDraft.titles.length >= 2 && $user?.id}
				{#await import('$lib/components/orbit/TaskBingo.svelte') then { default: TaskBingo }}
					<TaskBingo
						runId={run.run_id}
						agent={run.agent}
						chatId={$chatId}
						owner={$user.id}
						liveActivity={run.last_activity ?? ''}
						live={true}
					/>
				{:catch}<!-- an old page after an update -->{/await}
			{/if}
		</div>
		<div class="runner-actions flex min-w-0 flex-wrap items-center justify-end gap-1">
			{#if !flies(run.agent)}<!-- the flight's sky opens it otherwise -->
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
			<button
				type="button"
				class="halo-runner__stop shrink-0 rounded-full px-3 py-1 text-xs font-medium transition max-sm:px-3.5 max-sm:py-2"
				data-halo-background-runner-ask={run.run_id}
				title="在旁边问这个任务的事，不影响它执行"
				aria-label={`旁聊 ${runnerLabel(run.agent)} 的任务，不影响执行`}
				aria-expanded={$runnerSideChat?.run_id === run.run_id}
				on:click={() => ask(run)}
			>
				旁聊
			</button>
			<button
				type="button"
				class="halo-runner__stop shrink-0 rounded-full px-3 py-1 text-xs font-medium transition max-sm:px-3.5 max-sm:py-2"
				data-halo-background-runner-add={run.run_id}
				title="补充要求，这一轮跑完自动接着做，不用停"
				aria-label={`给 ${runnerLabel(run.agent)} 补充要求`}
				on:click={() => compose(`/${run.agent} 补充`)}
			>
				补充
			</button>
			<button
				type="button"
				class="halo-runner__stop shrink-0 rounded-full px-3 py-1 text-xs font-medium transition max-sm:px-3.5 max-sm:py-2"
				data-halo-background-runner-redirect={run.run_id}
				title="马上改方向：停下这一轮，在同一个会话里按新要求接着做，已经做过的不丢"
				aria-label={`让 ${runnerLabel(run.agent)} 马上按新要求改`}
				on:click={() => compose(`/${run.agent} 改`)}
			>
				马上改
			</button>
			<Dropdown bind:show={choosing[run.run_id]} side="top" align="end">
				<button
					type="button"
					class="halo-runner__stop shrink-0 rounded-full px-3 py-1 text-xs font-medium transition max-sm:px-3.5 max-sm:py-2"
					data-halo-background-runner-handoff={run.run_id}
					title="换一个 runner 接着做：带上你的原话、已有的结果和日志"
					aria-label={`换人接手 ${runnerLabel(run.agent)} 的任务`}
					aria-haspopup="menu"
					aria-expanded={Boolean(choosing[run.run_id])}
				>
					换人<span class="max-sm:hidden">接手</span>
				</button>

				<div slot="content">
					<DropdownMenu.Content
						class="z-50 w-56 max-w-[calc(100vw-1.5rem)] rounded-2xl border border-gray-300/30 bg-white px-1.5 py-1.5 shadow-lg dark:border-gray-700/50 dark:bg-gray-850 dark:text-white"
						sideOffset={8}
						side="top"
						align="end"
						transition={flyAndScale}
					>
						<div class="px-3 pt-1.5 pb-1 text-2xs text-gray-500 dark:text-gray-400">
							选好后填进输入框，发送才会停下 {runnerLabel(run.agent)} 并换人
						</div>
						{#each hermesHandoffRunners(run.agent) as runner (runner)}
							<DropdownMenu.Item
								class="flex min-h-10 cursor-pointer items-center rounded-xl px-3 py-2 text-sm hover:bg-gray-50 data-[highlighted]:bg-gray-50 dark:hover:bg-gray-800 dark:data-[highlighted]:bg-gray-800"
								on:click={() => {
									choosing[run.run_id] = false;
									compose(hermesHandoffText(runner, run.run_id));
								}}
							>
								<span data-halo-background-runner-handoff-to={runner}>{runnerLabel(runner)}</span>
							</DropdownMenu.Item>
						{/each}
					</DropdownMenu.Content>
				</div>
			</Dropdown>
			<button
				type="button"
				class="halo-runner__stop shrink-0 rounded-full px-3 py-1 text-xs font-medium transition max-sm:px-3.5 max-sm:py-2 disabled:opacity-60"
				class:is-armed={armed === run.run_id}
				disabled={stopping === run.run_id}
				data-halo-background-runner-stop={run.run_id}
				aria-label={armed === run.run_id
					? `确认停止 ${runnerLabel(run.agent)}`
					: `停止 ${runnerLabel(run.agent)}`}
				on:click={() => stop(run)}
			>
				{stopping === run.run_id ? '停止中…' : armed === run.run_id ? '确认停止' : '停止'}
			</button>
		</div>
	</div>
{/each}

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
	/* The Fold's outer screen: all five in one row. */
	@media (max-width: 380px) {
		.halo-runner__stop {
			padding-inline: 0.6rem;
		}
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
