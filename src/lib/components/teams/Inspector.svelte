<script lang="ts">
	import { createEventDispatcher, getContext, onDestroy, tick } from 'svelte';
	import { toast } from 'svelte-sonner';

	import {
		getTeamTask,
		markTeamAssistantReverted,
		retryTeamTask,
		sendTeamMessage,
		taskDiagnosis,
		type AssistantsApplied,
		type LiveTask,
		type TaskDetail,
		type TeamEvent,
		type TeamExecutor
	} from '$lib/apis/teams';
	import { teamFilePath } from '$lib/apis/teams';
	import { undoAssistantRun } from '$lib/apis/assistant-library';
	import AssistantChoiceTag from './AssistantChoiceTag.svelte';
	import ReportMarkdown from './ReportMarkdown.svelte';
	import RunnerBadge from './RunnerBadge.svelte';
	import StatusChip from './StatusChip.svelte';
	import RunQuestionCard from '$lib/components/chat/MessageInput/RunQuestionCard.svelte';
	import { parseMemberQuestions } from '$lib/utils/run-questions';
	import TeamAvatar from './TeamAvatar.svelte';
	import {
		avatarKind,
		EXECUTOR_OPTIONS,
		formatClock,
		isRunnerExecutor,
		KIND_LABEL,
		memberRunner,
		openParents,
		plainPreview,
		prepareReport,
		RUNNER_EVENT_LABEL,
		RUNNER_PHASE_LABEL,
		runnerLabel,
		SOURCE_LABEL,
		taskRunner,
		toneOf,
		type TaskState,
		type Tone
	} from './model';
	import { elapsed, now } from './clock';
	import {
		backupOf,
		needsRunner,
		pausesOnFail,
		runLine,
		stepRunOf,
		taskStep
	} from './deck/deck';
	import { TONE_DOT, TONE_TEXT } from './tones';

	const OUTCOME_LABEL: Record<string, string> = {
		completed: '完成',
		done: '完成',
		failed: '失败',
		crashed: '中途退出',
		blocked: '受阻',
		stopped: '已停止',
		timed_out: '超时',
		running: '执行中',
		reclaimed: '被收回重派',
		spawn_failed: '没启动起来',
		cancelled: '已取消',
		timeout: '超时',
		review_requested: '转评审'
	};

	const OUTCOME_TONE: Record<string, Tone> = {
		completed: 'done',
		done: 'done',
		failed: 'fail',
		crashed: 'fail',
		spawn_failed: 'fail',
		timed_out: 'fail',
		timeout: 'fail',
		blocked: 'deps',
		reclaimed: 'deps',
		stopped: 'stop',
		cancelled: 'stop',
		running: 'run',
		review_requested: 'user'
	};

	/** Details of the selected task or member. Read-only in a replay. */
	export let teamId: string;
	export let taskId: string | null = null;
	export let memberName: string | null = null;
	export let tasks: LiveTask[] = [];
	export let states: Map<string, TaskState> = new Map();
	export let members: {
		name: string;
		role: string;
		executor: string;
		focus?: string;
		status?: string;
		kind?: string;
		assistant?: {
			id: string;
			name: string;
			emoji?: string;
			description?: string;
			action?: string;
			version?: number | null;
		} | null;
		assistant_note?: string;
		recommended?: string;
		executor_source?: string;
		runner?: string | null;
		runner_note?: string;
		actualRunner?: string | null;
		model?: string;
	}[] = [];
	/** Workspace of the team: absolute paths in a result that point into it become links. */
	export let workspace: string | null = null;
	export let events: TeamEvent[] = [];
	export let replay = false;
	export let teamStopped = false;
	/** Bumped by the parent when new events arrive for the shown task, to refresh the detail. */
	export let refreshKey = 0;
	/** What approval did with each member's assistant (the team's plan.assistants_applied). */
	export let assistantsApplied: AssistantsApplied | null = null;

	const dispatch = createEventDispatcher();
	let detail: TaskDetail | null = null;
	let loadError = '';
	let loading = false;
	let logText: TaskDetail['log'] | null = null;
	let logLoading = false;
	let note = '';
	let sending = false;
	let lastExpect = '';
	let retrying = false;
	let switchExecutor: TeamExecutor | '' = '';
	let diagnosing: '' | 'apply' | 'again' = '';
	let loadedFor = '';
	// The log of a running task follows along (re-read every few seconds, kept scrolled to the end).
	const LOG_FOLLOW_MS = 4000;
	let follow = true;
	let logTimer: ReturnType<typeof setInterval> | null = null;
	let logEl: HTMLPreElement | null = null;

	$: task = tasks.find((t) => t.id === taskId) ?? null;
	$: state = task
		? (states.get(task.id) ?? { status: task.status, sub_status: task.sub_status })
		: null;
	$: member = members.find((m) => m.name === (task ? task.member : memberName)) ?? null;
	$: keyOf = new Map(tasks.map((t) => [t.id, t.key]));
	$: waitingFor =
		task && state?.sub_status === 'waiting_deps'
			? openParents(task, states).map((p) => keyOf.get(p) ?? p)
			: [];
	$: canWrite =
		!replay && !teamStopped && task && !['done', 'archived'].includes(state?.status ?? '');
	// A member that stopped on the board to ask (Kanban block, not a runner's open question) can be
	// started again too; a note answering it does that by itself.
	$: canRetry =
		!replay &&
		!teamStopped &&
		task &&
		(['failed', 'blocked'].includes(state?.sub_status ?? '') ||
			(state?.sub_status === 'waiting_user' && state?.status === 'blocked'));
	$: memberTasks = memberName ? tasks.filter((t) => t.member === memberName) : [];
	// A note to a member goes to the task it is on now, else its next unfinished one.
	$: memberTarget =
		memberTasks.find((t) => ['running', 'review'].includes(states.get(t.id)?.status ?? t.status)) ??
		memberTasks.find((t) => !['done', 'archived'].includes(states.get(t.id)?.status ?? t.status)) ??
		null;
	$: canWriteMember = !replay && !teamStopped && !!memberTarget;
	$: memberTools = memberName
		? events
				.filter((e) => e.member === memberName && (e.type === 'tool' || e.type === 'subagent'))
				.slice(-40)
				.reverse()
		: [];
	$: taskEvents = task
		? events
				.filter((e) => e.task_id === task.id && e.type !== 'tool')
				.slice(-30)
				.reverse()
		: [];
	$: decision = task ? taskRunner(task) : null;
	// a /work step: which one, what it runs on (or is set to), whether it pauses to ask, and — when it
	// stopped with no runner it may use — the backups you can switch it to
	$: taskMember = task ? members.find((m) => m.name === task?.member) : null;
	$: step = task ? taskStep(task) : null;
	$: stepRun = task ? stepRunOf(task, taskMember) : null;
	$: stepRunText = stepRun && (stepRun.model || stepRun.effort) ? runLine(null, stepRun.model, stepRun.effort) : '';
	$: pauses = task ? pausesOnFail(task) : false;
	$: waitingRunner = !replay && !!task && needsRunner(task, state);
	// what the member asked; a Hermes member's question is why its task is blocked
	$: question =
		replay || !task
			? ''
			: task.current_run?.question ||
				(state?.sub_status === 'waiting_user' && !waitingRunner && !task.quota ? task.block_reason : '');
	$: backups = waitingRunner ? backupOf(taskMember).filter((r) => r !== task?.executor) : [];
	$: trail = task?.trail ?? detail?.runner?.trail ?? [];
	$: memberDecision = member ? memberRunner(member) : null;
	$: resultMd = detail?.result
		? prepareReport(detail.result, { workspace, fileUrl: (path) => teamFilePath(teamId, path) })
		: '';

	/**
	 * Dot colour, headline and headline colour of one entry on a task's record. Status and attempt
	 * events are one short sentence, so that sentence is the headline and there is no body.
	 */
	const eventMark = (
		ev: TeamEvent
	): { dot: string; text: string; label: string; body: boolean } => {
		if (ev.type === 'message' && ev.who === 'user')
			return {
				dot: 'bg-violet-500',
				text: 'text-violet-700 dark:text-violet-300',
				label: `${ev.author ?? '你'} → ${ev.member ?? '成员'}`,
				body: true
			};
		if (ev.type === 'message')
			return {
				dot: 'bg-sky-500',
				text: 'text-gray-800 dark:text-gray-100',
				label: `${ev.member ?? ev.author ?? '成员'} 留言`,
				body: true
			};
		if (ev.type === 'handoff')
			return {
				dot: 'bg-gray-500 dark:bg-gray-400',
				text: 'text-gray-900 dark:text-gray-100',
				label: ev.data?.to?.length
					? `完成并交接 → ${ev.data.to.map((t) => t.member).join('、')}`
					: '完成',
				body: true
			};
		if (ev.type === 'runner')
			return {
				dot: 'bg-orange-500',
				text: 'text-orange-700 dark:text-orange-300',
				label: `${ev.data?.runner ?? 'runner'} ${RUNNER_EVENT_LABEL[ev.data?.phase] ?? ev.data?.phase ?? ''}`,
				body: true
			};
		if (ev.type === 'subagent')
			return {
				dot: 'bg-gray-300 dark:bg-gray-600',
				text: 'text-gray-500',
				label: ev.data?.phase === 'start' ? '派出子代理' : '子代理结束',
				body: true
			};
		return {
			dot: ev.sub_status ? TONE_DOT[toneOf(ev.sub_status)] : 'bg-gray-400 dark:bg-gray-500',
			text: 'text-gray-700 dark:text-gray-200',
			label: ev.text || (ev.type === 'delivery' ? '说明送达' : '状态变化'),
			body: false
		};
	};

	const load = async (id: string) => {
		loading = true;
		loadError = '';
		try {
			detail = await getTeamTask(localStorage.token, teamId, id);
		} catch (error) {
			loadError = `${error?.message ?? error}`;
		} finally {
			loading = false;
		}
	};

	$: if (taskId && !replay && `${taskId}:${refreshKey}` !== loadedFor) {
		if (!loadedFor.startsWith(`${taskId}:`)) {
			detail = null;
			logText = null;
			lastExpect = '';
		}
		loadedFor = `${taskId}:${refreshKey}`;
		load(taskId);
	}

	const loadLog = async (quiet = false) => {
		if (!taskId) return;
		const id = taskId;
		const atEnd = !logEl || logEl.scrollHeight - logEl.scrollTop - logEl.clientHeight < 24;
		if (!quiet) logLoading = true;
		try {
			const log = (await getTeamTask(localStorage.token, teamId, id, true)).log ?? null;
			if (id !== taskId) return;
			logText = log;
			await tick();
			if (logEl && (atEnd || !quiet)) logEl.scrollTop = logEl.scrollHeight;
		} catch (error) {
			if (!quiet) toast.error(`读取日志失败：${error?.message ?? error}`);
		} finally {
			logLoading = false;
		}
	};

	$: liveTask = ['running', 'review'].includes(state?.sub_status ?? '');
	$: following = !!logText && follow && liveTask && !replay;
	$: if (following && !logTimer) {
		logTimer = setInterval(() => loadLog(true), LOG_FOLLOW_MS);
	} else if (!following && logTimer) {
		clearInterval(logTimer);
		logTimer = null;
	}
	onDestroy(() => {
		if (logTimer) clearInterval(logTimer);
	});

	const send = async (words?: string) => {
		const body = (words ?? note).trim();
		const target = taskId ?? memberTarget?.id ?? null;
		if (!body || !target || sending) return;
		sending = true;
		try {
			const result = await sendTeamMessage(localStorage.token, teamId, target, body);
			if (words === undefined) note = '';
			lastExpect = result.expect;
			dispatch('changed');
		} catch (error) {
			toast.error(`${error?.message ?? error}`);
		} finally {
			sending = false;
		}
	};

	// The lead's suggestion for a failed task: apply it, or have the lead look again.
	$: diagnosis = canRetry ? (task?.diagnosis ?? null) : null;
	const diagnose = async (action: 'apply' | 'again') => {
		if (!taskId || diagnosing) return;
		diagnosing = action;
		try {
			await taskDiagnosis(localStorage.token, teamId, taskId, action);
			if (action === 'apply') toast.success('已按负责人的建议处理');
			dispatch('changed');
		} catch (error) {
			toast.error(`${error?.message ?? error}`);
		} finally {
			diagnosing = '';
		}
	};

	const retryOn = (runner: string) => retry(runner as TeamExecutor);
	const retry = async (executor?: TeamExecutor) => {
		if (!taskId || retrying) return;
		retrying = true;
		try {
			await retryTeamTask(localStorage.token, teamId, taskId, executor);
			toast.success(
				executor
					? `已切换为 ${runnerLabel(executor)} 并重新排队执行`
					: '已重新排队，会作为新的执行尝试开始；已完成的任务不会重做'
			);
			switchExecutor = '';
			dispatch('changed');
		} catch (error) {
			toast.error(`${error?.message ?? error}`);
		} finally {
			retrying = false;
		}
	};

	// The member's assistant as approval applied it; an upgrade this team made can be undone.
	$: choice = member ? (assistantsApplied?.members?.[member.name] ?? null) : null;
	let undoing = false;
	let showSystem = false;
	$: if (memberName) showSystem = false;
	const undoUpgrade = async () => {
		if (!choice?.id || undoing) return;
		undoing = true;
		try {
			await undoAssistantRun(localStorage.token, choice.id, `team:${teamId}`, choice.system ?? '');
			const team = await markTeamAssistantReverted(localStorage.token, teamId, choice.id);
			dispatch('team', team);
			toast.success(`已撤销对「${choice.name ?? '助手'}」的升级（这个团队仍按升级后的设定执行）`);
		} catch (error) {
			toast.error(`${error?.message ?? error}`);
		} finally {
			undoing = false;
		}
	};
</script>

<section
	class="flex flex-col gap-3 text-sm min-w-0"
	aria-label={task ? `任务 ${task.key} 详情` : `成员 ${memberName} 详情`}
	data-team-inspector
>
	<div class="flex items-start gap-2">
		<div class="min-w-0 flex-1">
			{#if task}
				<div class="flex items-center gap-2 flex-wrap">
					<span class="font-mono text-xs font-semibold text-gray-500">#{task.key}</span>
					<StatusChip
						status={waitingRunner ? 'waiting_user' : state?.sub_status}
						label={waitingRunner ? '等你换执行来源' : null}
						size="sm"
					/>
					{#if task.attempts > 0}<span class="text-xs text-gray-500">{task.attempts} 次执行</span
						>{/if}
				</div>
				<h3
					class="tm-display mt-1 break-words text-[15px] font-semibold text-gray-900 dark:text-gray-50"
				>
					{task.title}
				</h3>
			{:else if member}
				<div class="flex items-center gap-2.5">
					<TeamAvatar kind={avatarKind(member)} status={member.status} size={40} />
					<div class="min-w-0">
						<h3 class="font-semibold text-gray-900 dark:text-gray-100">{member.name}</h3>
						<div class="truncate text-xs text-gray-500">
							{member.role}{member.kind ? ` · ${KIND_LABEL[member.kind] ?? member.kind}` : ''}
						</div>
					</div>
				</div>
			{/if}
		</div>
		<button
			type="button"
			class="grid size-7 place-items-center rounded-lg text-gray-400 transition hover:bg-gray-500/10 hover:text-gray-700 dark:hover:text-gray-200"
			aria-label="关闭详情"
			title="关闭（Esc）"
			on:click={() => dispatch('close')}
			><svg class="size-3.5" viewBox="0 0 16 16" fill="none" aria-hidden="true"
				><path
					d="m4 4 8 8M12 4l-8 8"
					stroke="currentColor"
					stroke-width="1.6"
					stroke-linecap="round"
				/></svg
			></button
		>
	</div>

	{#if replay}
		<div
			class="rounded-xl border border-sky-500/20 bg-sky-500/[0.07] px-3 py-2 text-xs text-sky-800 dark:text-sky-200"
		>
			回放中：这里只显示到当前时点的记录，发送说明、重试等操作已停用。回到实时后可以操作。
		</div>
	{/if}

	{#if task}
		{#if member}
			<div class="flex items-center gap-2 text-xs text-gray-500">
				<TeamAvatar kind={avatarKind(member)} size={22} />
				<span class="min-w-0 truncate"
					>{member.name}（{member.assistant?.emoji
						? `${member.assistant.emoji} `
						: ''}{member.role}）</span
				>
			</div>
		{/if}
		{#if decision}
			<div class="rounded-xl border tm-hairline px-3 py-2 text-xs" data-task-runner>
				<div class="flex flex-wrap items-center gap-x-2 gap-y-1">
					<span class="text-gray-500">执行来源</span>
					<RunnerBadge
						chosen={decision.chosen}
						actual={decision.actual}
						reason={decision.reason}
						model={task?.model}
						ran
						size="sm"
					/>
					<span class="text-gray-400">{SOURCE_LABEL[decision.source] ?? ''}</span>
				</div>
				{#if step || stepRunText || pauses}
					<div class="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1" data-task-step-run>
						{#if step}<span class="text-gray-500" data-task-step={step.key}>{step.full}</span>{/if}
						{#if stepRunText}
							<span
								class="font-mono text-2xs {stepRun?.planned ? 'italic text-gray-500' : 'text-gray-700 dark:text-gray-200'}"
								data-task-run={stepRun?.planned ? 'planned' : 'actual'}
								>{stepRun?.planned ? '设定 ' : ''}{runnerLabel(stepRun?.runner)} · {stepRunText}</span
							>
						{/if}
						{#if pauses}
							<span class="text-2xs text-gray-500" data-task-pause>不可用时暂停问你</span>
						{/if}
					</div>
				{/if}
				{#if decision.changed && decision.chosen !== decision.actual}
					<div class="mt-1 text-amber-800 dark:text-amber-200">
						默认 {runnerLabel(decision.chosen)}，实际由 {runnerLabel(decision.actual)} 执行{decision.reason
							? `：${decision.reason}`
							: ''}
					</div>
				{/if}
				{#if task?.pending_fallback?.to}
					<p class="mt-1 text-amber-800 dark:text-amber-200" role="status">
						正核对是否已切换到 {runnerLabel(task.pending_fallback.to)}。确认前不会重复派发。
					</p>
				{/if}
				{#if trail.length}
					<ol class="mt-1.5 space-y-0.5 border-t tm-hairline pt-1.5" aria-label="改派记录">
						{#each trail as step}
							<li class="flex gap-1.5 text-gray-500">
								<time class="shrink-0 font-mono text-gray-400">{formatClock(step.at)}</time>
								<span class="min-w-0 break-words"
									>{RUNNER_PHASE_LABEL[step.phase] ?? step.phase}：{runnerLabel(step.from)} → {step.to
										? runnerLabel(step.to)
										: '无可用'}{step.reason ? `（${step.reason}）` : ''}</span
								>
							</li>
						{/each}
					</ol>
				{/if}
			</div>
		{/if}
		{#if waitingFor.length}
			<div
				class="rounded-xl border border-amber-500/20 bg-amber-500/[0.07] px-3 py-2 text-xs text-amber-800 dark:text-amber-200"
			>
				等待前置任务：{waitingFor.map((k) => `#${k}`).join('、')} 完成后才会开始（由派发器检查依赖，不会提前执行）。
			</div>
		{/if}
		{#if task.quota && !replay}
			<div
				class="rounded-xl border border-orange-500/25 bg-orange-500/[0.07] px-3 py-2 text-xs text-orange-900 dark:text-orange-100"
				data-task-quota={task.quota.state}
			>
				<b>{task.quota.status || '额度受限，等你决定'}</b>{task.quota.reason ? `：${task.quota.reason}` : ''}。
				{task.quota.state === 'waiting' ? '等待期间不占执行名额，随时可以改。' : '已有改动都保留着，选好之前不会自己继续。'}
				<button type="button" class="ml-1 font-medium underline underline-offset-2" on:click={() => dispatch('quota')} data-task-quota-go
					>去选择下一步</button
				>
			</div>
		{/if}
		{#if task.handoff?.to}
			<div
				class="rounded-xl border tm-hairline px-3 py-2 text-xs text-gray-600 dark:text-gray-300"
				data-task-handoff
			>
				{task.handoff.from ? `${runnerLabel(task.handoff.from)} 已交接给 ` : '已交接给 '}{runnerLabel(task.handoff.to)}{task.handoff.at
					? `（${formatClock(task.handoff.at)}）`
					: ''}。交接摘要已写进这个任务：需求和已批准的方案、已完成和没做完的、改动、测试结果，以及你中途补充的要求。
			</div>
		{/if}
		{#if task.terminated}
			<div class="rounded-xl border tm-hairline px-3 py-2 text-xs text-gray-600 dark:text-gray-300" data-task-terminated>
				你在额度暂停时终止了这个任务，做完的部分和改动都还在工作区。
			</div>
		{/if}
		{#if task.block_reason && task.block_reason !== question && !replay && !waitingRunner && !task.quota}
			<div
				class="rounded-xl border border-red-500/20 bg-red-500/[0.07] px-3 py-2 text-xs text-red-800 dark:text-red-200 whitespace-pre-wrap break-words"
			>
				{task.block_reason}
			</div>
		{/if}
		{#if question}
			<div
				class="rounded-xl border border-violet-500/20 bg-violet-500/[0.07] px-3 py-2 text-xs text-violet-900 dark:text-violet-100 whitespace-pre-wrap break-words"
			>
				<div class="font-semibold mb-1">{task.executor} 在等你回答：</div>
				{question}
			</div>
			{@const asked = canWrite && state?.sub_status === 'waiting_user' ? parseMemberQuestions(question) : []}
			{#if asked.length}
				<div data-team-task-questions>
					<RunQuestionCard
						embedded
						questions={asked}
						runner={task.member}
						runId="team:{teamId}:{task.id}:{task.attempts ?? 0}"
						{sending}
						onSend={(text) => void send(text)}
					/>
				</div>
			{/if}
		{/if}
		{#if !replay && task.current_run?.runner_phase === 'quota_wait'}
			<div
				class="rounded-xl border border-orange-500/20 bg-orange-500/[0.07] px-3 py-2 text-xs text-orange-900 dark:text-orange-100"
			>
				等待额度恢复（不是失败）：{task.current_run.resume_at
					? `约 ${task.current_run.resume_at} 自动续跑同一会话`
					: '额度恢复后自动继续'}
			</div>
		{/if}

		{#if diagnosis}
			<div
				class="diagnosis rounded-xl border px-3 py-2.5 text-xs"
				data-task-diagnosis={diagnosis.status}
			>
				<div class="flex items-center gap-2">
					<TeamAvatar
						kind="lead"
						size={18}
						status={diagnosis.status === 'thinking' ? 'running' : null}
					/>
					<span class="font-semibold text-gray-900 dark:text-gray-50">负责人诊断</span>
					{#if diagnosis.model}<span class="ml-auto font-mono text-2xs text-gray-500"
							>{diagnosis.model}</span
						>{/if}
				</div>
				{#if diagnosis.status === 'thinking'}
					<p class="tm-shimmer mt-1.5 text-gray-500">负责人在看原因和日志，想怎么处理…</p>
				{:else if diagnosis.status === 'failed'}
					<p class="mt-1.5 text-gray-600 dark:text-gray-300">
						没诊断出来：{diagnosis.error ?? '原因未知'}
					</p>
				{:else}
					<p
						class="mt-1.5 whitespace-pre-wrap break-words text-[12.5px] text-gray-800 dark:text-gray-100"
					>
						{diagnosis.cause}
					</p>
					<p class="mt-1.5 text-gray-600 dark:text-gray-300">
						<span class="font-medium text-violet-700 dark:text-violet-300"
							>建议：{diagnosis.action_label}</span
						>{#if diagnosis.action === 'switch_runner' && diagnosis.runner}（改由 {runnerLabel(
								diagnosis.runner
							)} 执行）{/if}
					</p>
					{#if diagnosis.note}
						<p
							class="mt-1 whitespace-pre-wrap break-words rounded-lg bg-violet-500/[0.07] px-2 py-1.5 text-gray-700 dark:text-gray-200"
						>
							{diagnosis.action === 'ask_user' ? '要问你：' : '给成员的说明：'}{diagnosis.note}
						</p>
					{/if}
					{#if diagnosis.action === 'ask_user'}
						<p class="mt-1 text-gray-500">
							在下面给成员写上你的答复：停下来等你的任务，发出去就接着做；失败的任务写完再点重试。
						</p>
					{/if}
				{/if}
				{#if diagnosis.status !== 'thinking'}
					<div class="mt-2 flex flex-wrap gap-2">
						{#if diagnosis.status === 'ready' && diagnosis.action !== 'ask_user'}
							<button
								type="button"
								class="tm-btn-primary !py-1 !text-xs"
								disabled={!!diagnosing || retrying}
								on:click={() => diagnose('apply')}
								data-diagnosis-apply>{diagnosing === 'apply' ? '正在处理…' : '按建议处理'}</button
							>
						{/if}
						<button
							type="button"
							class="tm-btn-ghost"
							disabled={!!diagnosing}
							on:click={() => diagnose('again')}
							data-diagnosis-again>{diagnosing === 'again' ? '正在请负责人…' : '再诊断一次'}</button
						>
					</div>
				{/if}
			</div>
		{/if}

		{#if waitingRunner}
			<div class="need-runner rounded-xl border px-3 py-2 text-xs" data-task-needs-runner>
				<div class="font-semibold text-violet-800 dark:text-violet-200">等你换执行来源</div>
				<p class="mt-1 whitespace-pre-wrap break-words text-gray-700 dark:text-gray-200">
					{task.block_reason ||
						`${runnerLabel(task.executor)} 现在不可用${pauses ? '，这一步设为暂停问你（不会自动换）' : ''}`}
				</p>
				<p class="mt-1 text-gray-500">选一个执行来源重试{backups.length ? '：' : '（下面「换执行来源」）'}</p>
				{#if backups.length}
					<div class="mt-2 flex flex-wrap gap-1.5">
						{#each backups as runner (runner)}
							<button
								type="button"
								class="tm-btn-primary !py-1 !text-xs"
								disabled={retrying}
								on:click={() => retryOn(runner)}
								data-task-backup={runner}
								>改用 {runnerLabel(runner)} 重试</button
							>
						{/each}
					</div>
				{/if}
			</div>
		{/if}
		{#if canRetry}
			<div class="flex flex-wrap items-center gap-2" data-task-retry-bar>
				<button
					type="button"
					class="{waitingRunner && backups.length ? 'tm-btn-ghost' : 'tm-btn-primary'} !py-1.5 !text-xs"
					disabled={retrying}
					on:click={() => retry()}>{retrying ? '正在重试…' : '重试这个任务'}</button
				>
				<div class="flex items-center gap-1.5">
					<select
						bind:value={switchExecutor}
						disabled={retrying}
						aria-label="更换执行来源"
						class="rounded-lg border border-gray-200 bg-white px-2 py-1 text-xs text-gray-800 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100"
						data-retry-switch-select
					>
						<option value="">换执行来源…</option>
						{#each EXECUTOR_OPTIONS as opt (opt.value)}
							<option value={opt.value}>{opt.label}</option>
						{/each}
					</select>
					{#if switchExecutor}
						<button
							type="button"
							class="tm-btn-ghost !py-1 !text-xs"
							disabled={retrying}
							on:click={() => switchExecutor && retry(switchExecutor)}
							data-retry-switch-apply>改用 {runnerLabel(switchExecutor)} 重试</button
						>
					{/if}
				</div>
			</div>
		{/if}

		{#if !replay}
			{#if loading && !detail}
				<div class="text-xs text-gray-500">正在读取详情…</div>
			{:else if loadError}
				<div class="text-xs text-red-600">读取详情失败：{loadError}</div>
			{/if}
			{#if detail}
				<details class="group">
					<summary class="tm-eyebrow cursor-pointer">任务说明</summary>
					<div
						class="tm-card-quiet tm-scroll mt-1 max-h-60 overflow-y-auto whitespace-pre-wrap break-words p-2.5 text-xs text-gray-700 dark:text-gray-300"
					>
						{detail.body}
					</div>
				</details>
				{#if resultMd}
					<div>
						<div class="tm-eyebrow">结果 / 交接</div>
						<div
							class="tm-scroll mt-1 max-h-96 overflow-y-auto rounded-xl border border-gray-900/[0.08] bg-gray-500/[0.05] px-3 py-2 dark:border-white/[0.08] dark:bg-white/[0.03]"
							data-task-result
						>
							<ReportMarkdown id={`team-task-${task.key}`} content={resultMd} />
						</div>
					</div>
				{/if}
				{#if detail.attempts.length}
					<div>
						<div class="tm-eyebrow">执行尝试</div>
						<ol class="mt-1 space-y-1">
							{#each detail.attempts as attempt (attempt.id)}
								{@const result = attempt.outcome ?? attempt.status}
								{@const tone = OUTCOME_TONE[result] ?? 'wait'}
								<li class="rounded-xl border tm-hairline px-2.5 py-1.5 text-xs">
									<div class="flex flex-wrap items-center gap-x-2 gap-y-0.5">
										<span
											class="size-1.5 shrink-0 rounded-full {TONE_DOT[tone]} {tone === 'run'
												? 'tm-pulse-dot text-sky-500'
												: ''}"
											aria-hidden="true"
										/>
										<span class="font-medium text-gray-800 dark:text-gray-100"
											>第 {attempt.n} 次</span
										>
										<span class="{TONE_TEXT[tone]} font-medium"
											>{OUTCOME_LABEL[result] ?? result}</span
										>
										{#if attempt.started_at}
											<span class="tm-num text-gray-500 dark:text-gray-400"
												>{attempt.ended_at
													? elapsed(attempt.ended_at - attempt.started_at)
													: elapsed($now - attempt.started_at)}</span
											>
										{/if}
										<span class="tm-num ml-auto text-2xs text-gray-500"
											>{formatClock(attempt.started_at)}{attempt.ended_at
												? ` – ${formatClock(attempt.ended_at)}`
												: ''}</span
										>
									</div>
									{#if attempt.runner_run_id}
										<div class="mt-0.5 break-all font-mono text-2xs text-gray-500">
											{attempt.runner ?? task.executor} run {attempt.runner_run_id}{attempt.parent_runner_run_id
												? `（接续 ${attempt.parent_runner_run_id}）`
												: ''}
										</div>
									{/if}
									{#if attempt.error}<div class="mt-0.5 break-words text-red-600 dark:text-red-300">
											{attempt.error}
										</div>{/if}
								</li>
							{/each}
						</ol>
					</div>
				{/if}
				<div>
					{#if logText}
						<div class="flex items-center justify-between text-xs">
							<span class="font-medium text-gray-600 dark:text-gray-300"
								>日志（{logText.source}，最后一段）</span
							>
							<span class="flex items-center gap-2">
								{#if liveTask && !replay}
									<button
										type="button"
										class="inline-flex items-center gap-1 {follow
											? 'text-[hsl(var(--tm-accent))]'
											: 'text-gray-400'}"
										aria-pressed={follow}
										title="运行中每 4 秒刷新一次并停在末尾"
										on:click={() => (follow = !follow)}
										data-log-follow
										><span
											class="size-1.5 rounded-full {following
												? 'tm-pulse-dot bg-[hsl(var(--tm-accent))] text-[hsl(var(--tm-accent))]'
												: 'bg-gray-400'}"
											aria-hidden="true"
										/>实时跟随</button
									>
								{/if}
								<button
									type="button"
									class="text-sky-600 hover:underline"
									on:click={() => loadLog()}>刷新</button
								>
							</span>
						</div>
						{#if logText.note}<div class="text-xs text-gray-500">{logText.note}</div>{/if}
						<pre
							bind:this={logEl}
							class="tm-scroll mt-1 max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-xl bg-[#0b0d13] p-3 text-2xs leading-snug text-gray-100 ring-1 ring-white/10">{logText.text ||
								'（空）'}</pre>
					{:else}
						<button
							type="button"
							class="tm-btn-ghost"
							disabled={logLoading}
							on:click={() => loadLog()}>{logLoading ? '读取中…' : '查看日志'}</button
						>
					{/if}
				</div>
			{/if}
		{/if}

		{#if taskEvents.length}
			<div data-task-timeline>
				<div class="tm-eyebrow">这个任务的记录</div>
				<ol class="trail relative mt-2 text-xs" aria-label="这个任务的记录，最新的在上面">
					{#each taskEvents as ev (ev.id)}
						{@const mark = eventMark(ev)}
						<li class="relative pb-2.5 pl-5 last:pb-0">
							<span
								class="absolute left-[3px] top-[5px] size-[7px] rounded-full ring-[3px] ring-[hsl(var(--tm-surface))] {mark.dot}"
								aria-hidden="true"
							/>
							<div class="flex min-w-0 items-center gap-1.5">
								<span class="min-w-0 truncate font-medium {mark.text}">{mark.label}</span>
								{#if ev.sub_status && (ev.type === 'status' || ev.type === 'attempt')}
									<StatusChip status={ev.sub_status} />
								{/if}
								<time class="tm-num ml-auto shrink-0 text-2xs text-gray-500"
									>{formatClock(ev.ts)}</time
								>
							</div>
							{#if ev.text && mark.body}
								<div
									class="mt-0.5 line-clamp-3 whitespace-pre-wrap break-words text-gray-600 dark:text-gray-300"
								>
									{plainPreview(ev.text)}
								</div>
							{/if}
						</li>
					{/each}
				</ol>
			</div>
		{/if}

		{#if canWrite}
			<form class="flex flex-col gap-1.5" on:submit|preventDefault={() => send()}>
				<label class="tm-eyebrow" for="team-note-{task.id}">给 {task.member} 补充说明</label>
				<textarea
					id="team-note-{task.id}"
					bind:value={note}
					rows="3"
					maxlength="4000"
					class="note w-full resize-y rounded-xl px-3 py-2 text-sm outline-none"
					placeholder={isRunnerExecutor(task.executor)
						? `${task.executor} 运行中收不到消息，会在它这一轮结束后续跑送达`
						: '成员正在执行时，会在当前这批工具调用结束后读到'}
					on:keydown={(e) => {
						if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) send();
					}}
				/>
				<div class="flex items-center gap-2">
					<button
						type="submit"
						class="tm-btn-primary !py-1.5 !text-xs"
						disabled={sending || !note.trim()}>{sending ? '发送中…' : '发送'}</button
					>
					<span class="text-2xs text-gray-500">Ctrl+Enter 发送 · 只发给这个任务的成员</span>
				</div>
				{#if lastExpect}<div class="text-xs text-violet-700 dark:text-violet-300">
						已排队：{lastExpect}
					</div>{/if}
			</form>
		{/if}
	{:else if member}
		{#if member.focus}<p class="text-xs text-gray-600 dark:text-gray-300">{member.focus}</p>{/if}
		<dl
			class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 rounded-xl border tm-hairline px-3 py-2 text-xs"
			data-member-profile
		>
			<dt class="text-gray-500">助手</dt>
			<dd class="flex min-w-0 flex-col gap-1 text-gray-800 dark:text-gray-200" data-member-assistant>
				{#if member.assistant}
					<span class="flex min-w-0 flex-wrap items-center gap-1.5">
						<span class="min-w-0 truncate" title={member.assistant.description ?? ''}
							>{member.assistant.emoji ?? ''} {member.assistant.name}</span
						>
						{#if member.assistant.version && member.assistant.action !== 'template'}
							<span class="tm-num text-2xs text-gray-500">第 {member.assistant.version} 版</span>
						{/if}
						<AssistantChoiceTag action={choice?.action ?? member.assistant.action} />
						{#if choice?.reverted}
							<span class="text-2xs text-gray-500">已撤销升级</span>
						{/if}
					</span>
				{:else if choice?.action === 'generic' || member.assistant_note}
					<span class="flex flex-wrap items-center gap-1.5">
						<AssistantChoiceTag action="generic" />
						<span class="text-2xs text-amber-700 dark:text-amber-300"
							>{choice?.note || member.assistant_note}</span
						>
					</span>
				{:else}
					<span class="text-gray-500">自定义角色（没有合适的助手）</span>
				{/if}
				{#if member.assistant && (choice?.reason || choice?.note)}
					<span class="text-2xs leading-relaxed text-gray-500"
						>{choice?.reason ?? ''}{#if choice?.note}<span class="text-amber-700 dark:text-amber-300"
								>{choice?.reason ? ' · ' : ''}{choice?.note}</span
							>{/if}</span
					>
				{/if}
				{#if choice?.action === 'update'}
					<span class="flex flex-wrap items-center gap-2 text-2xs">
						{#if choice.change}<span class="text-violet-700 dark:text-violet-300"
								>这次升级：{choice.change}</span
							>{/if}
						{#if choice.system}
							<button
								type="button"
								class="text-sky-700 hover:underline dark:text-sky-300"
								aria-expanded={showSystem}
								on:click={() => (showSystem = !showSystem)}
								>{showSystem ? '收起设定' : '查看升级后的设定'}</button
							>
						{/if}
						{#if !choice.reverted && !replay}
							<button
								type="button"
								class="text-gray-500 hover:text-red-600 disabled:opacity-50"
								disabled={undoing}
								on:click={undoUpgrade}
								title="把助手库里的这个助手恢复到升级前的版本；正在执行的任务不受影响"
								data-assistant-undo>{undoing ? '撤销中…' : '撤销升级'}</button
							>
						{/if}
					</span>
					{#if showSystem && choice.system}
						<pre
							class="tm-scroll max-h-48 overflow-y-auto whitespace-pre-wrap break-words rounded-lg border tm-hairline px-2 py-1.5 font-sans text-2xs leading-relaxed text-gray-600 dark:text-gray-300">{choice.system}</pre>
					{/if}
				{/if}
			</dd>
			<dt class="text-gray-500">执行来源</dt>
			<dd class="flex min-w-0 flex-wrap items-center gap-1.5">
				<RunnerBadge
					chosen={member.executor}
					actual={member.actualRunner ?? memberDecision?.actual ?? member.executor}
					model={member.model}
					size="sm"
				/>
				<span class="text-gray-400"
					>{SOURCE_LABEL[memberDecision?.source ?? 'auto']}{member.recommended &&
					member.recommended !== member.executor
						? `（推荐 ${runnerLabel(member.recommended)}）`
						: ''}</span
				>
			</dd>
		</dl>
		{#if canWriteMember && memberTarget}
			<form class="flex flex-col gap-1.5" on:submit|preventDefault={() => send()} data-member-note>
				<label class="tm-eyebrow" for="team-member-note-{member.name}"
					>给 {member.name} 补充说明（发到它{['running', 'review'].includes(
						states.get(memberTarget.id)?.status ?? memberTarget.status
					)
						? '正在做'
						: '接下来要做'}的 #{memberTarget.key}）</label
				>
				<textarea
					id="team-member-note-{member.name}"
					bind:value={note}
					rows="3"
					maxlength="4000"
					class="note w-full resize-y rounded-xl px-3 py-2 text-sm outline-none"
					placeholder={isRunnerExecutor(member.executor)
						? `${member.executor} 运行中收不到消息，会在它这一轮结束后续跑送达`
						: '成员正在执行时，会在当前这批工具调用结束后读到'}
					on:keydown={(e) => {
						if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) send();
					}}
				/>
				<button
					type="submit"
					class="tm-btn-primary self-start !py-1.5 !text-xs"
					disabled={sending || !note.trim()}>{sending ? '发送中…' : '发送'}</button
				>
				{#if lastExpect}<div class="text-xs text-violet-700 dark:text-violet-300">
						已排队：{lastExpect}
					</div>{/if}
			</form>
		{/if}
		<div>
			<div class="tm-eyebrow">负责的任务</div>
			<ul class="mt-1 space-y-1">
				{#each memberTasks as t (t.id)}
					<li>
						<button
							type="button"
							class="flex w-full items-center gap-2 rounded-xl border tm-hairline px-2 py-1.5 text-left text-xs tm-hover"
							on:click={() => dispatch('task', t.id)}
						>
							<span class="font-mono text-gray-500">#{t.key}</span>
							<span class="truncate flex-1">{t.title}</span>
							<StatusChip status={states.get(t.id)?.sub_status ?? t.sub_status} />
						</button>
					</li>
				{/each}
			</ul>
		</div>
		<div>
			<div class="tm-eyebrow">最近的工具记录</div>
			{#if memberTools.length === 0}
				<div class="mt-1 text-xs text-gray-500">还没有工具记录</div>
			{:else}
				<ol class="trail relative mt-2 text-2xs">
					{#each memberTools as ev (ev.id)}
						<li class="relative pb-1.5 pl-5 last:pb-0">
							<span
								class="absolute left-[4px] top-[5px] size-[5px] rounded-full bg-gray-300 ring-[3px] ring-[hsl(var(--tm-surface))] dark:bg-gray-600"
								aria-hidden="true"
							/>
							<div class="flex min-w-0 items-baseline gap-1.5">
								<span
									class="min-w-0 truncate font-mono font-medium text-gray-700 dark:text-gray-300"
									>{ev.data?.name ??
										(ev.data?.phase === 'start' ? '子代理开始' : '子代理结束')}</span
								>
								{#if ev.key}<span class="shrink-0 font-mono text-gray-400">#{ev.key}</span>{/if}
								<time class="tm-num ml-auto shrink-0 text-gray-400">{formatClock(ev.ts)}</time>
							</div>
							{#if ev.text}
								<div
									class="mt-0.5 line-clamp-2 break-words font-mono text-gray-500 dark:text-gray-400"
								>
									{ev.text}
								</div>
							{/if}
						</li>
					{/each}
				</ol>
			{/if}
		</div>
	{/if}
</section>

<style>
	/* needs you: the violet of 「等你」, lit like the head's ask */
	.need-runner {
		border-color: hsl(var(--tm-violet) / 0.45);
		background: hsl(var(--tm-violet) / 0.08);
		box-shadow: 0 0 18px -10px hsl(var(--tm-violet) / 0.8);
	}
	.diagnosis {
		border-color: hsl(var(--tm-violet) / 0.25);
		background: hsl(var(--tm-violet) / 0.05);
	}
	.note {
		border: 1px solid hsl(var(--tm-line-strong));
		background: hsl(var(--tm-surface-2));
		transition:
			border-color 0.15s ease,
			box-shadow 0.15s ease;
	}
	.trail::before {
		content: '';
		position: absolute;
		left: 6px;
		top: 8px;
		bottom: 6px;
		width: 1px;
		background: linear-gradient(hsl(var(--tm-line-strong)), hsl(var(--tm-line)) 85%, transparent);
	}
	.note:focus {
		border-color: hsl(var(--tm-accent) / 0.5);
		box-shadow: 0 0 0 3px hsl(var(--tm-accent) / 0.1);
	}
</style>
