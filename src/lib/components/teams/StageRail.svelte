<script lang="ts">
	import './teams.css';
	import '$lib/components/starcore/starcore.css';
	import type { TeamStage } from '$lib/apis/teams';
	import RunRail from '$lib/components/starcore/RunRail.svelte';
	import RunTelemetry from '$lib/components/starcore/RunTelemetry.svelte';
	import { settleSteps, type RunStep, type RunTone, type TelemetryItem } from '$lib/components/starcore/run-model';
	import { elapsed, now } from './clock';
	import { STAGE_MOVING, STAGE_STEPS, etaSentence, formatEta } from './model';

	/**
	 * 阶段条: where the team is (计划 → 批准 → 执行 → 整理结果 → 验收), what is happening right now,
	 * how long this stage has taken and about how long is left — the same for every status, so the
	 * user never waits without knowing why. Drawn with the starcore rail and read-outs (the team's
	 * hue), every figure straight from the stage the server computed.
	 */
	export let stage: TeamStage | null = null;
	/** Hide the five steps (a page that shows them elsewhere). */
	export let steps = true;
	/** Inside an enclosing console (TeamChatCard): no card chrome of its own. */
	export let embedded = false;
	/** List the members at work (a card that lists them itself says no). */
	export let lines = true;

	$: moving = !!stage && STAGE_MOVING.has(stage.key);
	$: stepState = new Map((stage?.steps ?? []).map((s) => [s.key, s.state]));
	$: spent = moving && stage?.started_at ? $now - stage.started_at : null;
	$: etaText = moving ? etaSentence(stage?.eta, stage?.at, $now) : '';
	$: runningLines = stage?.running ?? [];
	$: tone = (
		stage?.key === 'attention'
			? 'attention'
			: stage?.key === 'paused'
				? 'paused'
				: stage?.key === 'done'
					? 'done'
					: ['stopped', 'plan_failed', 'start_failed', 'cancelled'].includes(stage?.key ?? '')
						? 'ended'
						: stage?.key === 'approval'
							? 'waiting'
							: 'moving'
	) as RunTone;
	$: after = stage?.key === 'approval' ? stage.after_approval : null;

	// The five steps as the server says; a team that ended (or paused) shows where — the step it
	// was at is not "at work" any more.
	$: railSteps = ((): RunStep[] => {
		if (!stage?.steps?.length) return [];
		const list: RunStep[] = STAGE_STEPS.map((step) => ({
			key: step.key,
			label: step.label,
			state: stepState.get(step.key) ?? 'pending',
			...(step.key === 'run' && stage?.total ? { meter: { done: stage.done ?? 0, total: stage.total } } : {})
		}));
		if (tone === 'paused') return list.map((s) => (s.state === 'active' ? { ...s, state: 'stopped' } : s));
		if (tone === 'ended')
			return settleSteps(list, stage.key === 'plan_failed' || stage.key === 'start_failed' ? 'failed' : 'stopped');
		return list;
	})();

	$: telemetry = (
		stage
			? [
					{
						key: 'stage',
						label: '阶段',
						value: stage.label ?? '',
						lamp: tone,
						tone: tone === 'moving' || tone === 'done' ? 'hue' : tone === 'paused' || tone === 'waiting' ? 'paused' : undefined,
						valueAttrs: { 'data-stage-label': true }
					},
					{
						key: 'now',
						label: moving ? '当前动作' : tone === 'done' ? '完成' : '状态',
						value: stage.now ?? '',
						wide: true,
						live: moving,
						valueAttrs: { 'data-stage-now': true }
					},
					...(stage.total ? [{ key: 'tasks', label: '任务', value: `${stage.done ?? 0}/${stage.total}`, num: true }] : []),
					...(spent !== null
						? [{ key: 'spent', label: '已用', value: elapsed(spent), num: true, attrs: { 'data-stage-clock': true } }]
						: []),
					...(etaText
						? [
								{
									key: 'eta',
									label: '预计',
									value: etaText.replace(/^预计/, ''),
									title: stage.eta?.basis ?? '',
									valueAttrs: { 'data-stage-eta': true }
								}
							]
						: []),
					...(after
						? [
								{
									key: 'after',
									label: '批准后预计',
									value: `${formatEta(after.seconds, after.high)} 出结果`,
									title: after.basis ?? '',
									attrs: { 'data-stage-clock': true },
									valueAttrs: { 'data-stage-eta': true }
								}
							]
						: [])
				]
			: []
	) as TelemetryItem[];
</script>

{#if stage}
	<section
		class="stage {embedded ? 'stage-embedded' : 'tm-card stage-card'} {moving ? 'tm-live' : ''}"
		data-stage={stage.key}
		data-tone={tone}
		data-sc-kind="team"
		aria-label="当前阶段"
	>
		{#if steps && railSteps.length}
			<RunRail steps={railSteps} {tone} kind="team" label="阶段" />
		{/if}
		<RunTelemetry items={telemetry} label="当前阶段" />
		{#if lines && runningLines.length > 1}
			<ul class="sc-well stage-lines flex list-none flex-col gap-1" aria-label="正在执行的成员" data-stage-lines>
				{#each runningLines as l (l.key)}
					<li class="flex min-w-0 items-center gap-2 font-mono text-2xs">
						<span class="shrink-0 font-semibold text-gray-400">#{l.key}</span>
						<span class="shrink-0 text-gray-500">{l.member}</span>
						<span class="min-w-0 flex-1 truncate text-gray-700 dark:text-gray-200">{l.text}</span>
						{#if l.since}
							<span
								class="tm-num shrink-0 text-gray-400"
								title={l.typical ? `这类任务在本机通常 ${formatEta(l.typical, l.typical_high)}` : ''}
								>{elapsed($now - l.since)}{#if l.typical}<span class="opacity-70">
										/ 通常{formatEta(l.typical, l.typical_high).replace('约', '')}</span
									>{/if}</span
							>
						{/if}
					</li>
				{/each}
			</ul>
		{/if}
		{#if moving && stage.eta?.basis}
			<p class="text-2xs text-gray-400 dark:text-gray-500" data-stage-basis>
				{stage.eta.basis}{stage.key === 'running' ? '（含整理结果和验收）' : ''}
			</p>
		{:else if after?.basis}
			<p class="text-2xs text-gray-400 dark:text-gray-500" data-stage-basis>
				{after.basis}（含整理结果和验收）
			</p>
		{/if}
	</section>
{/if}

<style>
	.stage {
		display: flex;
		flex-direction: column;
		gap: 0.7rem;
	}
	.stage-card {
		padding: 0.85rem 1rem 0.9rem;
	}
	/* inside a console the console's own edge says it is working */
	.stage-embedded.tm-live::before,
	.stage-embedded.tm-live::after {
		display: none;
	}
	.stage-lines {
		margin: 0;
	}
	.stage-lines > li {
		margin: 0;
		list-style: none;
	}
	.stage-lines > li::marker {
		content: none;
	}
	/* 需要你处理 is a question from the team, not an error: the 协作台's violet, as before */
	.stage[data-tone='attention'] :global(.sc-cell[data-cell='stage'] > dd) {
		color: hsl(var(--tm-violet));
		font-weight: 600;
	}
	.stage[data-tone='attention'] :global(.sc-lamp) {
		background: hsl(var(--tm-violet));
	}
	.stage[data-tone='attention'] :global(.sc-pos) {
		color: hsl(var(--tm-violet));
	}
</style>
