<script lang="ts">
	import { onDestroy, onMount } from 'svelte';

	import { chatId, hermesBackgroundRuns, runnerSideChat } from '$lib/stores';
	import { describeBackgroundRun, runnerModelLabel } from '$lib/utils/run-activity';
	import { backgroundRunnerLabel as runnerLabel, createRunStopper } from '$lib/utils/runner-stop';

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
	const compose = (agent: string, word: '补充' | '改') =>
		window.dispatchEvent(
			new CustomEvent('chat:set-input', { detail: { prompt: `/${agent} ${word} `, before: true } })
		);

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

	$: runs = $hermesBackgroundRuns.filter((run) => run.chat_id === $chatId);

	// The reporter posts every few minutes (at least every 3); twice that without a
	// word means the runner may be stuck rather than working.
	const STALE_AFTER_SECONDS = 7 * 60;
	// What the runner last reported: its own words ("在做：核对部署…"), or — a runner that
	// narrates nothing yet — its last tool call ("最近：Bash: npm test"), shown as code.
	const COMMAND_RE = /^[A-Za-z][\w.-]*(?:#\d+)?:\s/;
	const describeActivity = (text: string | null | undefined) => {
		const value = String(text ?? '').trim();
		return { text: value, command: COMMAND_RE.test(value) };
	};
	const quietMinutes = (run: { updated_at: number }, at: number) => {
		const quiet = at - Number(run.updated_at || 0);
		return run.updated_at && quiet > STALE_AFTER_SECONDS ? Math.floor(quiet / 60) : 0;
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
		<span class="halo-runner__ring" aria-hidden="true"><span></span></span>
		<div class="halo-runner-info min-w-0 flex-1">
			<div class="flex min-w-0 items-baseline gap-1.5 tabular-nums">
				<span class="halo-runner__name font-display shrink-0">{runnerLabel(run.agent)}</span>
				<span class="truncate text-gray-500 dark:text-gray-400"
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
		</div>
		<div class="runner-actions flex shrink-0 items-center gap-1">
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
				on:click={() => compose(run.agent, '补充')}
			>
				补充
			</button>
			<button
				type="button"
				class="halo-runner__stop shrink-0 rounded-full px-3 py-1 text-xs font-medium transition max-sm:px-3.5 max-sm:py-2"
				data-halo-background-runner-redirect={run.run_id}
				title="马上改方向：停下这一轮，在同一个会话里按新要求接着做，已经做过的不丢"
				aria-label={`让 ${runnerLabel(run.agent)} 马上按新要求改`}
				on:click={() => compose(run.agent, '改')}
			>
				马上改
			</button>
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
