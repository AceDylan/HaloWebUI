<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { toast } from 'svelte-sonner';

	import './teams.css';
	import { chatId as currentChatId, pendingMessageReveal } from '$lib/stores';
	import {
		deployTeamChanges,
		followUpTeamConclusion,
		getTeam,
		getTeamEvents,
		type LiveSnapshot,
		type Team,
		type TeamChangeRequest,
		type TeamStage
	} from '$lib/apis/teams';
	import LeadDesk from './LeadDesk.svelte';
	import StageRail from './StageRail.svelte';
	import RunConsole from '$lib/components/starcore/RunConsole.svelte';
	import RunRail from '$lib/components/starcore/RunRail.svelte';
	import { settleSteps, shortId, type RunStep, type RunTone } from '$lib/components/starcore/run-model';
	import StatusChip from './StatusChip.svelte';
	import TeamChatActions from './TeamChatActions.svelte';
	import TeamAvatar from './TeamAvatar.svelte';
	import PlanDoc from './PlanDoc.svelte';
	import QuotaDecision from './QuotaDecision.svelte';
	import ReleaseDecision from './ReleaseDecision.svelte';
	import TeamResultBar from './TeamResultBar.svelte';
	import ContinueStopped from './ContinueStopped.svelte';
	import { liveStates, PHASE_LABEL, planDocState, workflowBadgeClass, workflowLabel } from './model';
	import { tookText } from './deck/listing';
	import { waitingOn } from './quota';
	import { acceptanceCount } from './acceptance';
	import CrewStack from './deck/CrewStack.svelte';
	import PipelineStrip from './deck/PipelineStrip.svelte';
	import EngineMark from './deck/EngineMark.svelte';
	import StrategyLine from './deck/StrategyLine.svelte';
	import {
		lastSwitch,
		layerPipeline,
		needsRunner,
		runLine,
		stepRunOf,
		strategyOf,
		switchLine,
		taskStep
	} from './deck/deck';

	/**
	 * A 协作台 team in its chat: who is on it and where it is, live — the same stage rail as the
	 * 协作台 page. What the team needs from the user is done right here (approve the plan, answer
	 * a member, retry, stop: TeamChatActions) — the 协作台 is one click away for the details — and
	 * once the result is written, the way to it: in this chat (it comes back as its own reply).
	 */
	export let teamId: string;
	/** The chat around the card: whether the team's result is already in it, and where. */
	export let history: { messages?: Record<string, any> } | null = null;

	// Every 5 s while something moves; a team can work for an hour, so a stage that stays the
	// same is read less often (10 s after a minute, 20 s after five), and again at 5 s once it moves.
	const POLL_MS = 5000;
	const POLL_SLOW_MS = [10000, 20000];
	const POLL_HIDDEN_MS = 30000;
	const SETTLED = new Set(['done', 'stopped', 'plan_failed', 'start_failed', 'cancelled']);
	const ENDED = new Set(['stopped', 'plan_failed', 'start_failed', 'cancelled']);

	let team: Team | null = null;
	let live: LiveSnapshot | null = null;
	let stage: TeamStage | null = null;
	let error = '';
	let gone = false;
	let bringing = false;
	let redeploying = false;
	let timer: ReturnType<typeof setTimeout> | null = null;
	let destroyed = false;
	let lastSeen = '';
	let unchanged = 0;

	// 对负责人说, right here: the same desk as the 协作台 page (an answer, or a plan change to
	// apply), while the team is on the board — also after it finished (new work reopens it).
	let leadChange: TeamChangeRequest | null = null;
	let livePhase = '';
	let liveStopped = false;
	let leadOpen = false;
	const OPEN_CHANGE = new Set(['thinking', 'ready', 'answered', 'failed']);
	$: canTalk = !gone && team?.status === 'running' && !!livePhase && livePhase !== 'stopped' && !liveStopped;
	$: showLead = canTalk && (leadOpen || OPEN_CHANGE.has(leadChange?.status ?? ''));
	const leadChanged = () => {
		unchanged = 0;
		void load();
	};

	// Hermes tells Telegram about a running team (a member's question, a failed task, the result)
	// unless the team is in front of the user. The workbench says so while it is open; so does this
	// card while its chat is on screen: the result comes back right here, a push would only repeat
	// it. Every 12 s (Hermes' window is 25 s), until a quarter of an hour after the team finished
	// (its done notice waits for the result and the lead's check).
	const WATCH_MS = 12000;
	const WATCH_AFTER_FINISH_MS = 15 * 60 * 1000;
	let watchTimer: ReturnType<typeof setTimeout> | null = null;
	let watchSeq = 0;
	let settledSeenAt = 0;
	$: if (settled && !settledSeenAt) settledSeenAt = Date.now();
	// nothing left for Hermes to announce: gone, ended before it ran, or finished long enough ago
	const watchOver = () => {
		if (destroyed || gone) return true;
		if (!settled) return false;
		if (team?.status !== 'running') return true;
		const finished = team.finished_at ? team.finished_at * 1000 : settledSeenAt;
		return Date.now() - finished >= WATCH_AFTER_FINISH_MS;
	};
	const watch = async () => {
		if (watchTimer) clearTimeout(watchTimer);
		if (watchOver()) return;
		// a team on the board only (planning has nothing Hermes would announce)
		if (document.visibilityState !== 'hidden' && team?.status === 'running') {
			try {
				const page = await getTeamEvents(localStorage.token, teamId, watchSeq, 1, true);
				watchSeq = Math.max(watchSeq, page.latest_seq ?? 0, page.next_after ?? 0);
			} catch {
				// best effort: at worst Telegram hears about it as before
			}
		}
		if (!watchOver()) watchTimer = setTimeout(watch, WATCH_MS);
	};

	$: key = stage?.key ?? '';
	$: deploy = live?.team?.deploy ?? null;
	$: workflow = team?.workflow ?? live?.team?.workflow ?? team?.plan?.workflow ?? 'auto';
	$: promotedFrom = team?.promoted_from ?? live?.team?.promoted_from ?? team?.plan?.promoted_from ?? null;
	$: workPreset = team?.work_preset ?? live?.team?.work_preset ?? team?.plan?.work_preset ?? null;
	$: workflowText = workflowLabel(workflow, promotedFrom, workPreset);
	$: deployRunning = deploy?.status === 'running';
	$: acceptance = live?.team?.conclusion?.acceptance;
	$: autoDeployPending =
		key === 'done' &&
		!!team?.auto_deploy &&
		!live?.team?.project_cleaned &&
		!deploy &&
		acceptance?.status === 'ready' &&
		acceptance?.verdict !== 'unmet' &&
		Date.now() / 1000 - Number(acceptance?.at ?? 0) < 45;
	// done, but its release is held back, failed or cut off: never a plain 「已完成」
	$: release = key === 'done' ? (stage?.release ?? null) : null;
	$: releaseWaits = !!release && release.state !== 'recovering';
	$: finished = key === 'done' && !release;
	// 额度受限: tasks (or the release) that stopped on a spent quota and wait for your choice
	$: quotaHolds = live?.team?.quota_holds ?? [];
	$: settled =
		gone ||
		(!deployRunning &&
			!autoDeployPending &&
			!quotaHolds.length &&
			release?.state !== 'recovering' &&
			(SETTLED.has(key) || (team?.status === 'running' && team.phase === 'stopped')));
	$: shellMoving = (!settled || deployRunning) && key !== 'approval' && key !== 'paused';
	$: hasActions =
		!!team &&
		key !== 'done' &&
		(Boolean(team.plan && ['plan_ready', 'start_failed'].includes(team.status)) ||
			team.status === 'plan_failed' ||
			team.status === 'planning' ||
			(team.status === 'running' &&
				!['completed', 'stopped'].includes(live?.team?.phase ?? team.phase ?? '') &&
				live?.team?.state !== 'stopped'));
	$: chip =
		finished
			? 'done'
			: releaseWaits || key === 'approval' || key === 'attention'
				? 'waiting_user'
				: ['plan_failed', 'start_failed'].includes(key)
					? 'failed'
					: ['stopped', 'cancelled'].includes(key)
						? 'stopped'
						: 'running';
	$: chipLabel =
		finished ? '已完成' : (stage?.label ?? PHASE_LABEL[team?.status ?? ''] ?? '协作');
	// the decisions are made in the card; the 协作台 link is for the details
	$: action = key === 'approval' ? '细看计划' : '在协作台看';
	$: roster = team?.roster ?? [];
	// the plan written after the go-ahead (.halo/plan.md), once it is final or its author asks
	$: planDoc = planDocState(team?.plan, live?.tasks);
	// 乘组: who is on it, each in the ring of its state once the team runs
	$: crew = live?.members?.length
		? live.members.map((m) => ({ name: m.name, role: m.role, status: m.status, runner: m.runner ?? m.executor }))
		: roster.map((m) => ({ name: m.name, role: m.role }));
	$: leadState =
		team?.status === 'planning'
			? 'running'
			: key === 'done'
				? 'done'
				: key === 'attention'
					? 'waiting_user'
					: team?.status === 'running' && !settled
						? 'coordinating'
						: null;
	// 流程链 (mini): the team's real steps once it runs, its deploy the last of them
	$: liveTasks = live?.tasks ?? [];
	// the /work strategy the team was planned with (Hermes' brief, the plan's, the record's)
	$: workStrategy = strategyOf(live?.team, team?.plan, team);
	$: pipeNodes = liveTasks.length
		? layerPipeline(liveTasks, liveStates(liveTasks), deploy, {
				ship: !!team?.auto_deploy && !live?.team?.project_cleaned && !!team?.project,
				strategy: workStrategy
			})
		: [];
	// the same chain as a fight (starcore/RunConsole): a node done is a foe beaten
	$: fightSteps = pipeNodes.map(
		(node): RunStep => ({
			key: node.key,
			label: node.label,
			state: node.state === 'waiting' ? 'active' : node.state,
			note: node.sub,
			meter: node.meter
		})
	);
	// who is at work now, on what (the run's model (effort), or what the step is set to) — and how
	// it got there when its runner changed; a step stopped for a runner is on the actions below
	$: working = liveTasks.filter(
		(t) => (['running', 'review'].includes(t.sub_status) || (t.sub_status === 'quota_wait' && !t.quota)) && !needsRunner(t)
	);
	$: quotaWaiting = waitingOn(liveTasks, quotaHolds.map((h) => h.task_id)).length;
	$: atWork = working
		.slice(0, 3)
		.map((t) => {
			const run = stepRunOf(t, live?.members?.find((m) => m.name === t.member));
			const moved = lastSwitch(t);
			return {
				id: t.id,
				key: t.key,
				member: t.member,
				runner: t.executor,
				// the step as the chain names it (后端开发, 复审·2 …)
				step: ((node) => (node?.taskIds?.length === 1 ? node.label : taskStep(t)?.label) ?? '')(
					pipeNodes.find((n) => n.taskIds?.includes(t.id))
				),
				run: run ? runLine(run.runner, run.model, run.effort) : '',
				planned: !!run?.planned,
				moved: moved?.to ? `${switchLine(moved)}${moved.reason ? `：${moved.reason}` : ''}` : ''
			};
		});
	// done: the read-outs that say something the status chip does not (no second 「已完成」)
	$: doneReadouts = [
		stage?.total ? { key: 'tasks', label: '任务', value: `${stage.done ?? stage.total}/${stage.total}` } : null,
		team?.approved_at && team?.finished_at && team.finished_at > team.approved_at
			? { key: 'took', label: '用时', value: tookText(team.finished_at - team.approved_at).replace('用时 ', '') }
			: null,
		acceptance?.status === 'ready' && acceptance.verdict
			? {
					key: 'acceptance',
					label: '验收',
					value: [{ met: '达成', partial: '部分达成', unmet: '没有达成' }[acceptance.verdict], acceptance.items?.length ? acceptanceCount(acceptance) : '']
						.filter(Boolean)
						.join(' · '),
					tone: acceptance.verdict === 'met' ? 'ok' : acceptance.verdict === 'unmet' ? 'bad' : 'warn'
				}
			: null
	].filter((x): x is { key: string; label: string; value: string; tone?: string } => !!x);
	// the release rail folds to one line once it went through — unless this card watched it go
	let sawDeployRun = false;
	let deployOpen = false;
	$: if (deploy?.status === 'running') sawDeployRun = true;
	$: deployFolded = deploy?.status === 'succeeded' && !sawDeployRun && !deployOpen;
	// the actions and 对负责人说 share one row while the team works
	$: talkInActions = hasActions && team?.status === 'running';
	$: facts = [
		team?.member_count ? `负责人 + ${team.member_count} 位成员` : '负责人在组队',
		team?.task_count ? `${team.task_count} 个任务` : '',
		team?.project?.name ? `在 ${team.project.name} 里做` : '',
		team?.input_receipt?.state === 'delivered' ? `成员已收到 ${team.input_receipt.received} 个文件`
			: team?.input_receipt?.state === 'blocked' ? '材料没交齐，还没开工'
			: team?.inputs?.length ? `附带 ${team.inputs.length} 个文件` : ''
	].filter(Boolean);

	// The team's result posted into this chat: the reply under its 「协作任务结论」 notice (the
	// newest version when it was written more than once).
	const findResult = (h: typeof history, id: string): string | null => {
		const prefix = `team:${id}:`;
		let found: { id: string; at: number } | null = null;
		for (const m of Object.values(h?.messages ?? {})) {
			const runId = m?.hermes_notice?.run_id;
			const reply = m?.childrenIds?.[0];
			if (m?.role !== 'user' || typeof runId !== 'string' || !runId.startsWith(prefix) || !reply)
				continue;
			const at = Number(m.timestamp ?? 0);
			if (!found || at >= found.at) found = { id: reply, at };
		}
		return found?.id ?? null;
	};
	$: resultId = team?.outputs?.chat_posted?.message_id || findResult(history, teamId);

	const jump = () => {
        if (resultId && $currentChatId) {
            if (history?.messages?.[resultId]) pendingMessageReveal.set({ chatId: $currentChatId, messageId: resultId });
            else goto(`/teams/${teamId}/conclusion`);
        }
    };
	// 「重新同步结果」: a team that finished before its chat existed, or whose result did not
	// make it in (the chat was busy).
	const bring = async () => {
		if (bringing) return;
		bringing = true;
		try {
			const out = await followUpTeamConclusion(localStorage.token, teamId);
			if (out.busy) toast.info('这个对话正在回答别的问题，结果稍后会补进来');
			if (out.chat_id && out.chat_id !== $currentChatId) await goto(`/c/${out.chat_id}`);
		} catch (e) {
			toast.error(`${(e as Error)?.message ?? e}`);
		} finally {
			bringing = false;
		}
	};

	const redeploy = async () => {
		if (redeploying) return;
		redeploying = true;
		try {
			await deployTeamChanges(localStorage.token, teamId, true);
			toast.success('已启动推送与部署流水线');
			unchanged = 0;
			void load();
		} catch (e) {
			toast.error(`${(e as Error)?.message ?? e}`);
		} finally {
			redeploying = false;
		}
	};

	// the console's tone: the same reading of the stage as its rail (StageRail)
	$: tone = (
		key === 'attention'
			? 'attention'
			: key === 'paused'
				? 'paused'
				: releaseWaits
					? 'attention'
				: finished
					? 'done'
					: ENDED.has(key)
						? 'ended'
						: key === 'approval'
							? 'waiting'
							: 'moving'
	) as RunTone;
	$: sigil = (
		finished ? 'done' : releaseWaits ? 'idle' : ['plan_failed', 'start_failed'].includes(key) ? 'failed' : shellMoving ? 'live' : 'idle'
	) as 'idle' | 'live' | 'done' | 'failed';

	// 交付与部署: the pipeline's own steps as the server reports them, a second, smaller rail; a
	// pipeline that failed or was cut off is marked where.
	const DEPLOY_STATE: Record<string, RunStep['state']> = {
		done: 'done',
		running: 'active',
		failed: 'failed',
		skipped: 'skipped',
		pending: 'pending'
	};
	$: deploySteps = ((): RunStep[] => {
		const list: RunStep[] = (deploy?.steps ?? []).map((s) => ({
			key: s.key,
			label: s.label,
			state: DEPLOY_STATE[s.status] ?? 'pending',
			...(s.detail ? { note: s.detail } : {})
		}));
		if (deploy?.status === 'failed') return settleSteps(list, 'failed');
		if (deploy?.status === 'interrupted') return settleSteps(list, 'stopped');
		return list;
	})();
	$: deployTone = (
		deploy?.status === 'running'
			? 'moving'
			: deploy?.status === 'succeeded'
				? 'done'
				: deploy?.status === 'failed'
					? 'attention'
					: 'paused'
	) as RunTone;

	const load = async () => {
		try {
			const data = await getTeam(localStorage.token, teamId);
			team = data.team;
			live = data.live ?? null;
			stage = data.stage ?? stage;
			leadChange = data.live?.team?.change ?? null;
			livePhase = data.live?.team?.phase ?? '';
			liveStopped = data.live?.team?.state === 'stopped';
			error = '';
			// what the card shows, not the clock fields (at, eta) that differ on every read
			const seen = JSON.stringify([
				team?.status,
				team?.phase,
				team?.task_count,
				team?.workflow,
				team?.promoted_from,
				team?.work_preset,
				stage?.key,
				stage?.now,
				stage?.steps,
				stage?.done,
				stage?.task,
				stage?.release?.state,
				leadChange?.status,
				data.live?.team?.deploy?.status,
				data.live?.team?.deploy?.step,
				(data.live?.team?.quota_holds ?? []).map((h) => [h.id, h.state])
			]);
			unchanged = seen === lastSeen ? unchanged + 1 : 0;
			lastSeen = seen;
		} catch (e) {
			if ((e as any)?.status === 404) {
				gone = true; // deleted on the 协作台: nothing more to read
				return;
			}
			error = `${(e as any)?.message ?? e}`;
		}
		schedule();
	};

	const schedule = () => {
		if (timer) clearTimeout(timer);
		// a settled team still answers 对负责人说: read on until the lead has
		if (destroyed || (settled && leadChange?.status !== 'thinking' &&
			(key !== 'done' || resultId || Date.now() - settledSeenAt > 10 * 60 * 1000))) return;
		const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
		const visible = unchanged >= 36 ? POLL_SLOW_MS[1] : unchanged >= 12 ? POLL_SLOW_MS[0] : POLL_MS;
		timer = setTimeout(load, hidden ? POLL_HIDDEN_MS : visible);
	};

	const onVisibility = () => {
		if (document.visibilityState !== 'visible') return;
		if (!settled) {
			unchanged = 0;
			load();
		}
		void watch();
	};

	onMount(() => {
		load().then(() => watch());
		document.addEventListener('visibilitychange', onVisibility);
	});
	onDestroy(() => {
		destroyed = true;
		if (timer) clearTimeout(timer);
		if (watchTimer) clearTimeout(watchTimer);
		if (typeof document !== 'undefined')
			document.removeEventListener('visibilitychange', onVisibility);
	});
</script>

<!-- not-prose: the chat's Markdown typography must not number the rail's steps -->
<div
	class="not-prose mb-6 mt-2 max-w-2xl"
	data-teams-ui
	data-team-chat-card={teamId}
	data-team-chat-state={gone ? 'gone' : key || 'loading'}
>
	{#if gone}
		<div
			class="tm-card-quiet flex items-center gap-2.5 px-3.5 py-2.5 text-xs text-gray-500 dark:text-gray-400"
			data-team-chat-gone
		>
			<TeamAvatar kind="lead" size={22} />
			这个协作任务已经在协作台删除了；对话和发回来的结果都还在。
		</div>
	{:else}
		<RunConsole
			kind="team"
			variant="card"
			code={shortId(teamId)}
			title={team?.title ?? '协作任务'}
			{tone}
			live={shellMoving}
			{fightSteps}
			cast={atWork.map((one) => ({ model: one.runner || one.member, name: one.member, on: true }))}
			sigilState={sigil}
			wrapTitle
			stageAttrs={{ 'aria-label': '协作任务的进度' }}
		>
			<svelte:fragment slot="status">
				<span class="flex items-center gap-1.5">
					{#if workflowText}
						<span
							class="shrink-0 rounded-full px-2 py-[2px] text-2xs font-medium leading-none {workflowBadgeClass(
								workflow
							)}"
							data-team-chat-workflow={workflow}>{workflowText}</span
						>
					{/if}
					{#if team}<StatusChip status={chip} label={chipLabel} size="sm" />{/if}
				</span>
			</svelte:fragment>
			<div slot="facts" class="tm-chat-facts flex min-w-0 items-center gap-1.5 text-2xs text-gray-500 dark:text-gray-400">
				{#if crew.length}
					<span class="shrink-0" aria-hidden="true"
						><CrewStack lead={{ status: leadState }} members={crew} max={5} size={18} /></span
					>
				{/if}
				<span class="truncate">协作 · {facts.join(' · ')}</span>
			</div>
			<a slot="aside" href="/teams/{teamId}" class="tm-btn-ghost shrink-0 !text-xs" data-team-chat-open>{action} ↗</a>

			{#if pipeNodes.length}
				<div class="tm-chat-pipe" data-team-chat-pipeline>
					<PipelineStrip nodes={pipeNodes} size="sm" label="协作流程" />
				</div>
			{/if}
			{#if atWork.length && !settled}
				<ul class="tm-chat-now" aria-label="正在做" data-team-chat-now>
					{#each atWork as w (w.id)}
						<li data-team-chat-now-task={w.key} title={w.moved || null}>
							<i class="sc-lamp" data-tone="moving" aria-hidden="true" />
							<EngineMark runner={w.runner} />
							<span class="tm-chat-now-who">{w.member}</span>
							{#if w.step}<span class="tm-chat-now-step">{w.step}</span>{/if}
							{#if w.run}<span class="tm-chat-now-run" data-planned={w.planned || undefined}>{w.run}</span>{/if}
							{#if w.moved}<span class="tm-chat-now-moved" data-team-chat-moved>改派</span>{/if}
						</li>
					{/each}
					{#if working.length > atWork.length}
						<li class="tm-chat-now-more" data-team-chat-now-more>还有 {working.length - atWork.length} 个在跑</li>
					{/if}
				</ul>
			{/if}
			{#if workStrategy && key !== 'done'}
				<div class="tm-chat-strategy" data-team-chat-strategy>
					<StrategyLine strategy={workStrategy} />
				</div>
			{/if}
			{#if stage && key === 'done'}
				{#if doneReadouts.length}
					<dl class="tm-chat-read" data-team-chat-readouts>
						{#each doneReadouts as r (r.key)}
							<div data-readout={r.key} data-tone={r.tone}><dt>{r.label}</dt><dd>{r.value}</dd></div>
						{/each}
					</dl>
				{/if}
			{:else if stage}
				<StageRail {stage} embedded steps={!pipeNodes.length} lines={!(atWork.length && !settled)} />
				{#if ENDED.has(key) && team?.error}
					<p class="text-xs text-gray-500 dark:text-gray-400">{team.error}</p>
				{/if}
			{:else if error}
				<p class="text-xs text-amber-700 dark:text-amber-300">读不到团队的进度：{error}</p>
			{:else}
				<div class="sc-well h-14 animate-pulse" aria-busy="true" />
			{/if}

			{#if deploy}
				<div class="tm-deploy sc-well flex flex-col gap-2 text-xs" data-team-chat-deploy={deploy.status}>
					<div class="flex flex-wrap items-center gap-x-2 gap-y-1">
						<span class="tm-deploy-eyebrow">交付与部署</span>
						<span class="flex items-center gap-1.5 font-medium">
							{#if deploy.status === 'running'}
								<i class="sc-lamp" data-tone="moving" aria-hidden="true" /><span class="text-gray-800 dark:text-gray-100"
									>交付与部署中</span
								>
							{:else if deploy.status === 'succeeded'}
								<span class="text-emerald-700 dark:text-emerald-300">已自动合并推送并上线</span>
							{:else if deploy.quota_hold}
								<span class="text-amber-700 dark:text-amber-300">额度受限，发布已暂停</span>
							{:else if deploy.status === 'interrupted'}
								<span class="text-amber-700 dark:text-amber-300"
									>{deploy.ended_by_user ? '你终止了这次发布' : '发布已中断'}</span
								>
							{:else if deploy.status === 'skipped'}
								<span class="text-amber-700 dark:text-amber-300">还没有发布</span>
							{:else}
								<span class="text-red-700 dark:text-red-300">推送部署失败</span>
							{/if}
						</span>
						{#if deploy.sha}
							<span class="font-mono text-2xs text-gray-500">{deploy.sha.slice(0, 8)}</span>
						{/if}
						{#if deploy.ci_url}
							<a
								href={deploy.ci_url}
								target="_blank"
								rel="noopener noreferrer"
								class="tm-deploy-link ml-auto text-2xs hover:underline"
								data-team-chat-ci>CI ↗</a
							>
						{/if}
						{#if !deploy.quota_hold && (['interrupted', 'failed'].includes(deploy.status) || (deploy.status === 'skipped' && !releaseWaits))}
							<button
								type="button"
								class="tm-btn-ghost {deploy.ci_url ? '' : 'ml-auto'} !px-2 !py-0.5 !text-2xs"
								disabled={redeploying}
								on:click={redeploy}
								data-team-chat-redeploy
								>{redeploying ? '启动中…' : deploy.status === 'interrupted' ? '核对并恢复发布' : '重试推送部署'}</button
							>
						{/if}
					</div>
					{#if deploySteps.length}
						<div class="tm-deploy-rail" data-folded={deployFolded || undefined}>
							<RunRail steps={deploySteps} tone={deployTone} kind="team" label="交付与部署的步骤" dense={deployFolded} />
							{#if deploy.status === 'succeeded' && !sawDeployRun}
								<button
									type="button"
									class="tm-deploy-toggle"
									aria-expanded={!deployFolded}
									on:click={() => (deployOpen = deployFolded)}
									data-team-chat-deploy-toggle>{deployFolded ? '展开' : '收起'}</button
								>
							{/if}
						</div>
					{/if}
					{#if deploy.error && !deploy.quota_hold && !(deploy.status === 'skipped' && releaseWaits)}
						<p class="text-2xs leading-relaxed text-red-700 dark:text-red-300">{deploy.error}</p>
					{/if}
				</div>
			{/if}

			<svelte:fragment slot="foot">
				{#if planDoc}
					<div class="wb-shell-section flex flex-wrap items-center gap-2 text-xs text-gray-600 dark:text-gray-300" data-team-chat-plan-doc={planDoc}>
						<span class="min-w-0 flex-1">{planDoc === 'asking' ? '规划写好了，看过再回答' : key === 'done' ? '这次按这份规划做的' : '规划已定稿，成员按它来做'}</span>
						<PlanDoc {teamId} draft={planDoc === 'asking'} className="tm-btn-ghost !px-2.5 !py-1 !text-xs" />
					</div>
				{/if}
				{#if quotaHolds.length}
					<div class="wb-shell-section" data-team-chat-quota>
						<QuotaDecision
							holds={quotaHolds}
							{teamId}
							project={team?.project?.name ?? ''}
							teamState={live?.team?.state ?? ''}
							waiting={quotaWaiting}
							compact
							on:changed={leadChanged}
						/>
					</div>
				{/if}
				{#if release && ['held', 'skipped'].includes(release.state)}
					<div class="wb-shell-section" data-team-chat-release>
						<ReleaseDecision {teamId} {release} canFill={leadChange?.status !== 'thinking'} on:changed={leadChanged} />
					</div>
				{/if}
				{#if key === 'stopped' && live?.team?.stop_confirmed === true}
					<div class="wb-shell-section">
						<ContinueStopped {teamId} tasks={live.tasks ?? []} on:changed={leadChanged} />
					</div>
				{/if}
				{#if key === 'done'}
					<div class="wb-shell-foot flex flex-col gap-2.5" data-team-chat-done>
						<div class="tm-chat-result">
							<span class="tm-chat-result-text"
								><b>完整结果已整理好</b><span>{resultId ? '已发回这个对话，可以接着追问' : '结果已生成，正在等待同步到对话'}</span></span
							>
							{#if resultId}
								<button type="button" class="tm-btn-ghost tm-jump !px-2.5 !py-1 !text-xs" on:click={jump} data-team-chat-jump
									>看结果 ↓</button
								>
							{:else}
								<button
									type="button"
									class="tm-btn-ghost tm-jump !px-2.5 !py-1 !text-xs disabled:opacity-60"
									disabled={bringing}
									on:click={bring}
									data-team-chat-bring>{bringing ? '正在同步…' : '重新同步结果'}</button
								>
							{/if}
						</div>
						<TeamResultBar {teamId} team={false} />
					</div>
				{/if}

				{#if team && key !== 'done' && hasActions}
					<div class="wb-shell-section flex flex-col gap-2.5">
						<TeamChatActions {teamId} {team} {live} stageKey={key} on:changed={leadChanged}>
							<svelte:fragment slot="talk">
								{#if canTalk && !showLead}
									<button
										type="button"
										class="tm-talk inline-flex items-center gap-1.5 text-xs font-medium"
										on:click={() => (leadOpen = true)}
										data-team-chat-talk
									>
										<span class="tm-talk-dot size-1.5 rounded-full" aria-hidden="true" />
										{livePhase === 'completed' ? '还要补什么？对负责人说 →' : '追加或调整？对负责人说 →'}
									</button>
								{/if}
							</svelte:fragment>
						</TeamChatActions>
					</div>
				{/if}

				{#if showLead || (canTalk && !talkInActions)}
					<div class="wb-shell-foot">
						{#if showLead}
							<LeadDesk {teamId} change={leadChange} phase={livePhase} on:changed={leadChanged} />
						{:else}
							<button
								type="button"
								class="tm-talk inline-flex items-center gap-1.5 text-xs font-medium"
								on:click={() => (leadOpen = true)}
								data-team-chat-talk
							>
								<span class="tm-talk-dot size-1.5 rounded-full" aria-hidden="true" />
								{livePhase === 'completed' ? '还要补什么？对负责人说 →' : '追加或调整？对负责人说 →'}
							</button>
						{/if}
					</div>
				{/if}
			</svelte:fragment>
		</RunConsole>
	{/if}
</div>

<style>
	.tm-chat-pipe {
		padding: 0.25rem 0.1rem 0;
	}
	.tm-chat-facts {
		margin-top: 0.4rem;
	}
	/* done: what the chip does not already say, in one band */
	.tm-chat-read {
		display: flex;
		flex-wrap: wrap;
		gap: 0.25rem 1.25rem;
		margin: 0;
		padding: 0 0.1rem;
	}
	.tm-chat-read > div {
		display: inline-flex;
		align-items: baseline;
		gap: 0.4rem;
	}
	.tm-chat-read dt {
		font-size: 11px;
		color: hsl(var(--tm-muted));
	}
	.tm-chat-read dd {
		margin: 0;
		font: 600 12.5px/1.2 var(--font-mono);
		font-variant-numeric: tabular-nums;
		color: hsl(var(--tm-ink));
	}
	.tm-chat-read [data-tone='warn'] dd {
		font-family: var(--font-sans);
		color: hsl(32 88% 32%);
	}
	.tm-chat-read [data-tone='ok'] dd {
		font-family: var(--font-sans);
		color: hsl(158 64% 30%);
	}
	.tm-chat-read [data-tone='bad'] dd {
		font-family: var(--font-sans);
		color: hsl(var(--tm-bad));
	}
	:global(.dark) .tm-chat-read [data-tone='warn'] dd {
		color: hsl(var(--tm-warn));
	}
	:global(.dark) .tm-chat-read [data-tone='ok'] dd {
		color: hsl(var(--tm-ok));
	}
	.tm-chat-result {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem 0.75rem;
		font-size: 12px;
	}
	.tm-chat-result-text {
		display: flex;
		min-width: 0;
		flex: 1 1 13rem;
		flex-direction: column;
		gap: 0.1rem;
		color: hsl(var(--tm-muted));
	}
	.tm-chat-result-text > b {
		font-weight: 600;
		color: hsl(var(--tm-ink));
	}
	.tm-deploy-rail {
		display: flex;
		min-width: 0;
		align-items: center;
		gap: 0.5rem;
	}
	.tm-deploy-rail > :global(.sc-rail) {
		min-width: 0;
		flex: 1;
	}
	.tm-deploy-toggle {
		flex: none;
		align-self: flex-start;
		border-radius: 6px;
		padding: 0.1rem 0.35rem;
		font-size: 11px;
		color: hsl(var(--sc-hue));
	}
	.tm-deploy-toggle:hover {
		background: hsl(var(--sc-hue) / 0.08);
	}
	.tm-chat-now-more {
		padding-left: 0.85rem;
		font-size: 11px;
		color: hsl(var(--tm-muted));
	}
	.tm-chat-now {
		display: flex;
		min-width: 0;
		flex-direction: column;
		gap: 0.2rem;
		margin: 0;
		padding: 0 0.1rem;
		list-style: none;
		font-size: 11.5px;
	}
	.tm-chat-now > li {
		display: flex;
		min-width: 0;
		align-items: center;
		gap: 0.4rem;
		margin: 0;
	}
	.tm-chat-now-who {
		flex: none;
		font-weight: 600;
		color: hsl(var(--tm-ink) / 0.9);
	}
	.tm-chat-now-step {
		flex: none;
		color: hsl(var(--tm-muted));
	}
	.tm-chat-now-run {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font: 10.5px/1.4 var(--font-mono);
		color: hsl(var(--tm-muted));
	}
	.tm-chat-now-run[data-planned] {
		font-style: italic;
		opacity: 0.7;
	}
	.tm-chat-now-moved {
		flex: none;
		border-radius: 4px;
		padding: 0 0.25rem;
		font-size: 9.5px;
		font-weight: 600;
		color: hsl(var(--tm-warn));
		background: hsl(var(--tm-warn) / 0.12);
	}
	.tm-chat-strategy {
		padding: 0 0.1rem;
	}
	.tm-talk {
		color: hsl(var(--tm-ink) / 0.72);
		transition: color 0.15s ease;
	}
	.tm-talk:hover {
		color: hsl(var(--tm-ink));
	}
	/* 交付与部署: a recessed panel with its own, smaller rail */
	.tm-deploy {
		--sc-node: 13px;
	}
	.tm-deploy :global(.sc-rail) {
		--sc-node: 13px;
	}
	.tm-deploy :global(.sc-step-label) {
		font-size: 11px;
	}
	.tm-deploy-eyebrow {
		font-family: var(--font-mono);
		font-size: 0.625rem;
		font-weight: 600;
		letter-spacing: 0.14em;
		color: hsl(var(--sc-hue));
	}
	.tm-deploy-link,
	.tm-jump {
		color: hsl(var(--sc-hue));
	}
	.tm-jump {
		border-color: hsl(var(--sc-hue) / 0.3);
	}
	.tm-jump:hover {
		color: hsl(var(--sc-hue));
		border-color: hsl(var(--sc-hue) / 0.55);
		background: hsl(var(--sc-hue) / 0.06);
	}
	.tm-talk-dot {
		background: hsl(var(--sc-hue));
	}
</style>
