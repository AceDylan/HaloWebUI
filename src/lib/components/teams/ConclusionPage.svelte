<script lang="ts">
	import { onDestroy, onMount } from 'svelte';

	import './teams.css';
	import { chatId as currentChatId, mobile, showSidebar, user } from '$lib/stores';
	import { playOn } from '$lib/components/orbit/on';
	import { getTeam, type LiveSnapshot, type Team } from '$lib/apis/teams';
	import MenuLines from '$lib/components/icons/MenuLines.svelte';
	import AcceptanceReport from './AcceptanceReport.svelte';
	import { acceptanceCount, acceptanceItems, acceptanceVerdict, onlineCheckPending } from './acceptance';
	import ConclusionView from './ConclusionView.svelte';
	import WorkRunRecap from './WorkRunRecap.svelte';
	import { workRunRecap } from './work-run-recap';
	import { elapsed } from './clock';
	import { liveStates, PHASE_LABEL, runnerLabel, workflowLabel } from './model';
	import CrewStack from './deck/CrewStack.svelte';
	import EngineMark from './deck/EngineMark.svelte';
	import MissionHeader from './deck/MissionHeader.svelte';
	import PipelineStrip from './deck/PipelineStrip.svelte';
	import { deployHeadline, layerPipeline, strategyOf, uniqueEngines } from './deck/deck';
	import { shortId } from '$lib/components/starcore/run-model';

	/** The conclusion as a page of its own: wide reading column, table of contents, print-friendly. */
	export let teamId: string;

	let team: Team | null = null;
	// Set by ConclusionView: the reading column is beside a table of contents only when there is one.
	let tocVisible = false;
	let live: LiveSnapshot | null = null;
	let error = '';
	let view: ConclusionView;
	let refresh: ReturnType<typeof setTimeout> | undefined;
	let destroyed = false;
	// the parts of the page the chat links to (…/conclusion#files, #process)
	const PARTS = [
		{ key: 'files', label: '产出文件' },
		{ key: 'process', label: '过程记录' }
	];

	$: phase = live?.team.phase ?? team?.phase ?? 'running';
	$: done = live?.tasks.filter((t) => t.status === 'done').length ?? 0;
	$: total = live?.tasks.length ?? team?.task_count ?? 0;
	$: members = team?.plan?.members ?? [];
	$: runners = [...new Set((live?.tasks ?? []).map((t) => t.executor).filter(Boolean))];
	$: workflow = live?.team.workflow ?? team?.workflow ?? team?.plan?.workflow;
	$: recap = workRunRecap(live, workflow);
	$: took = workflow !== 'work' && team?.approved_at && team?.finished_at ? team.finished_at - team.approved_at : null;
	$: leadModel =
		live?.team.lead_model?.model ?? team?.plan?.lead_model?.model ?? team?.plan?.lead?.model ?? '';
	// 交付报告: how it ended at a glance — the chain it went through, who flew it, the verdict
	$: tasks = live?.tasks ?? [];
	$: deploy = live?.team.deploy ?? null;
	$: pipeNodes = tasks.length
		? layerPipeline(tasks, liveStates(tasks), deploy, { strategy: strategyOf(live?.team, team?.plan, team) })
		: [];
	$: acceptance = live?.team.conclusion?.acceptance ?? null;
	$: verdict =
		acceptance?.status === 'ready'
			? acceptance.verdict === 'met'
				? { text: '目标已达成', tone: undefined }
				: acceptance.verdict === 'unmet'
					? { text: '没有达成', tone: 'fail' }
					: { text: ['部分达成', acceptanceCount(acceptance)].filter(Boolean).join(' · '), tone: 'wait' }
			: null;
	$: crew = (live?.members ?? members).map((m) => ({
		name: m.name,
		role: m.role,
		status: 'status' in m ? (m as { status: string }).status : null
	}));
	$: workflowText = workflowLabel(team?.workflow, team?.promoted_from, team?.work_preset);
	$: headerStatus = phase === 'completed' ? 'done' : phase === 'stopped' ? 'stopped' : 'running';
	$: debriefInput = {
		teamId,
		title: team?.title ?? '',
		phase,
		done,
		total,
		tookSec: took,
		acceptanceVerdict: acceptance?.status === 'ready' ? acceptance.verdict : null,
		acceptanceItems: acceptance ? acceptanceItems(acceptance) : [],
		deployStatus: deploy?.status ?? null,
		runners: runners.map(runnerLabel),
		crewNames: crew.map((m) => m.name).filter(Boolean)
	};

	const load = async () => {
		try {
			const data = await getTeam(localStorage.token, teamId);
			if (destroyed) return;
			team = data.team;
			live = data.live;
			// the team's chat is the one lit in the history while its result is read
			if (team?.chat_id) currentChatId.set(team.chat_id);
			const state = live?.team;
			const acceptance = state?.conclusion?.acceptance;
			const deployPending =
				state?.auto_deploy &&
				!state.project_cleaned &&
				!state.deploy &&
				acceptance?.status === 'ready' &&
				Date.now() / 1000 - Number(acceptance.at ?? 0) < 45;
			if (
				deployPending ||
				onlineCheckPending(acceptance, state?.deploy) ||
				['concluding', 'checking', 'illustrating', 'deploying', 'archiving'].includes(
					data.stage?.key ?? ''
				)
			) {
				refresh = setTimeout(load, 5000);
			}
		} catch (e) {
			if (!team && !destroyed) error = `${(e as Error)?.message ?? e}`;
		}
	};
	onMount(() => {
		void load();
	});
	onDestroy(() => {
		destroyed = true;
		if (refresh) clearTimeout(refresh);
		if (team?.chat_id && $currentChatId === team.chat_id) currentChatId.set('');
	});
</script>

<div
	class="tm-ambient relative flex h-screen max-h-[100dvh] w-full max-w-full flex-col"
	data-conclusion-page
	data-teams-ui
	data-sc-kind="team"
>
	<div class="tm-scroll flex-1 overflow-y-auto px-4 pb-16 sm:px-6" data-deck-scroll>
		{#if error}
			<div class="mx-auto mt-16 max-w-md text-center text-sm text-gray-500">
				{error}
				<div class="mt-3"><a class="text-sky-600 hover:underline" href="/teams">回到协作台</a></div>
			</div>
		{:else}
			<div class="mx-auto w-full max-w-6xl pt-3 sm:pt-4">
				<div class="mb-6 sm:mb-8">
					<MissionHeader
						title={team?.title ?? ''}
						code={team ? shortId(team.id) : ''}
						status={team ? headerStatus : null}
						statusLabel={PHASE_LABEL[phase] ?? phase}
						workflow={team?.workflow ?? null}
						{workflowText}
						backHref="/teams/{teamId}"
						backLabel="工作台"
					>
						<svelte:fragment slot="lead">
							{#if $mobile}
								<button
									class="-ml-1 rounded-xl p-1.5 hover:bg-gray-100 dark:hover:bg-gray-850"
									on:click={() => showSidebar.set(!$showSidebar)}
									aria-label="切换侧栏"><MenuLines /></button
								>
							{/if}
						</svelte:fragment>
						<svelte:fragment slot="actions">
							{#if team?.chat_id}
								<a
									href="/c/{team.chat_id}"
									class="tm-btn-ghost"
									title="这个协作任务的对话：目标、进度卡片和发回的结果，可以接着追问"
									data-conclusion-chat>回到对话</a
								>
							{/if}
						</svelte:fragment>
						<svelte:fragment slot="now">
							<span class="dk-code shrink-0">交付报告</span>
							{#if team}
								<span class="min-w-0 truncate text-gray-500 dark:text-gray-400" title={team.goal}>{team.goal}</span>
							{/if}
						</svelte:fragment>
						<svelte:fragment slot="readouts">
							{#if total}<span class="dk-readout" data-readout="tasks">任务<b>{done}/{total}</b></span>{/if}
							{#if took !== null}<span class="dk-readout" data-readout="took">用时<b>{elapsed(took)}</b></span>{/if}
							{#if verdict}<span class="dk-readout" data-tone={verdict.tone} data-readout="acceptance">验收<b>{verdict.text}</b></span>{/if}
							{#if deploy}
								<span class="dk-readout" data-tone={deploy.status === 'failed' ? 'fail' : deploy.status === 'running' ? 'run' : undefined} data-readout="deploy"
									>部署<b>{deployHeadline(deploy)}{deploy.sha ? ` · ${deploy.sha.slice(0, 7)}` : ''}</b></span
								>
							{/if}
						</svelte:fragment>
						{#if pipeNodes.length}
							<div class="dk-row" data-conclusion-pipeline>
								<PipelineStrip nodes={pipeNodes} size="sm" label="这次协作走过的步骤" />
							</div>
						{/if}
						<div class="dk-row flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-gray-500 dark:text-gray-400" data-conclusion-facts>
							{#if crew.length}
								<span class="flex items-center gap-2">
									<CrewStack lead={{ status: phase === 'completed' ? 'done' : null }} members={crew} max={6} size={22} />
									负责人 + {crew.length} 位成员
								</span>
							{/if}
							{#if runners.length}
								<span class="flex items-center gap-1">
									{#each uniqueEngines(runners) as r (r)}<EngineMark runner={r} />{/each}
									<span class="font-mono">{runners.map(runnerLabel).join(' · ')}</span>
								</span>
							{/if}
							{#if leadModel}
								<span>负责人 <span class="font-mono text-gray-700 dark:text-gray-300">{leadModel}</span></span>
							{/if}
							<span class="ml-auto flex flex-wrap items-center gap-1.5" data-conclusion-parts>
								{#each PARTS as part (part.key)}
									<a
										href="#{part.key}"
										class="tm-btn-ghost !py-1 !text-xs"
										on:click={() => view?.reveal(part.key)}
										data-conclusion-part={part.key}>{part.label} ↓</a
									>
								{/each}
								<a href="/teams/{teamId}" class="tm-btn-ghost !py-1 !text-xs" data-conclusion-team>成员与任务板</a>
							</span>
						</div>
					</MissionHeader>
				</div>
				{#if recap}<WorkRunRecap {recap} class="mb-4" />{/if}
				{#if $playOn && $user?.id && team}
					{#await import('$lib/components/orbit/MissionDebriefBar.svelte') then { default: MissionDebriefBar }}
						<MissionDebriefBar input={debriefInput} owner={$user.id} />
					{:catch}<!-- optional play layer -->{/await}
				{/if}
				{#if acceptance && acceptanceItems(acceptance).length}
					<details class="accept-card tm-card-quiet mb-4" open={acceptance.verdict !== 'met'} data-conclusion-acceptance>
						<summary><b>逐项验收</b><span>{acceptanceVerdict(acceptance)} · {acceptanceCount(acceptance)}</span></summary>
						<div class="mt-3"><AcceptanceReport {teamId} {acceptance} /></div>
					</details>
				{/if}
				<ConclusionView
					bind:this={view}
					{teamId}
					variant="page"
					bind:tocVisible
					title={team?.title ?? ''}
					{phase}
					brief={live?.team.conclusion}
					progress={{ done, total }}
					chatId={team?.chat_id ?? null}
					vaultMode={team?.vault_mode}
					outputs={team?.outputs}
				/>
			</div>
		{/if}
	</div>
</div>

<style>
	.accept-card {
		padding: 0.75rem 1rem;
	}
	.accept-card summary {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: 0 0.6rem;
		min-height: 1.75rem;
		cursor: pointer;
		font-size: 13px;
	}
	.accept-card summary > span {
		font-size: 12px;
		color: hsl(var(--tm-muted));
	}
</style>
