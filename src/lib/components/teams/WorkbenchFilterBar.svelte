<script lang="ts">
	import { createEventDispatcher } from 'svelte';

	import { elapsed, now } from './clock';
	import { avatarKind } from './model';
	import { LEAD_LANE_ID } from './narrative';
	import CrewCard from './deck/CrewCard.svelte';
	import CrewStack from './deck/CrewStack.svelte';
	import PipelineStrip from './deck/PipelineStrip.svelte';
	import { crewTone, effortOf, switchReasonOf, type PipeNode } from './deck/deck';

	/**
	 * The command deck's two rows under the mission header: the pipeline (流程链 — the team's real
	 * steps, each a stage filter) and the crew (乘组 — the lead and every member: the engine on it,
	 * its state, what it does now; each a member filter, with the way to its details). On a phone
	 * a crew card opens the member's details instead (the feed lives in its own tab there).
	 */
	export let lead: { name: string; role: string; status: string; model?: string; now?: string };
	export let members: {
		name: string;
		role: string;
		status: string;
		executor: string;
		actualRunner?: string | null;
		chosenRunner?: string | null;
		model?: string;
		planned?: boolean;
		pause?: boolean;
		needsRunner?: boolean;
		currentKey?: string | null;
		currentTitle?: string | null;
		waitingFor?: string[];
		since?: number | null;
		assistant?: { name: string; emoji?: string } | null;
		activity?: { text: string; ts: number; type: string } | null;
		[key: string]: unknown;
	}[] = [];
	export let nodes: PipeNode[] = [];
	/** The steps the stage filter knows (a step the run has not reached has none). */
	export let stageIds: string[] = [];
	export let memberFilter: string | null = null;
	export let stageFilter: string | null = null;
	/** Phone: a crew card opens the details. */
	export let touch = false;
	/** A replay: no running clocks. */
	export let replay = false;
	/** A finished team: the crew folds into one row of faces until opened. */
	export let collapsible = false;
	let crewOpen = false;
	$: crewShown = !collapsible || crewOpen || !!memberFilter;

	const dispatch = createEventDispatcher<{
		member: string | null;
		inspectMember: string;
		stage: string | null;
	}>();

	const nowOf = (m: (typeof members)[number]) => {
		if (m.needsRunner) return m.currentKey ? `#${m.currentKey} 等你换执行来源` : '等你换执行来源';
		const tone = crewTone(m.status);
		if (tone === 'run')
			return m.activity?.text || (m.currentKey ? `#${m.currentKey} ${m.currentTitle ?? ''}`.trim() : '执行中');
		if (tone === 'user') return m.currentKey ? `等你回复 · #${m.currentKey}` : '等你回复';
		if (tone === 'fail') return m.currentKey ? `#${m.currentKey} 没完成，可以重试` : '没完成，可以重试';
		if (tone === 'wait')
			return m.waitingFor?.length ? `等 ${m.waitingFor.join('、')} 完成` : m.status === 'quota_wait' ? '等额度恢复' : '排队中';
		if (tone === 'done') return '已完成';
		if (tone === 'stop') return '已停止';
		return '待命';
	};
	const pickMember = (name: string) => {
		if (touch) dispatch('inspectMember', name);
		else dispatch('member', memberFilter === name ? null : name);
	};
	const pickStage = (key: string | null) => {
		if (key && !stageIds.includes(key)) return;
		dispatch('stage', key);
	};
	$: crewCount = members.length + 1;
	$: pad = (n: number) => String(n).padStart(2, '0');
</script>

<section class="deck-controls flex min-w-0 flex-col" aria-label="流程与乘组" data-workbench-filter>
	{#if nodes.length}
		<div class="dk-row deck-row" data-deck-pipeline>
			<span class="deck-label" aria-hidden="true"
				><span class="dk-code">流程</span><span class="deck-count">{pad(nodes.length)} 步</span></span
			>
			<div class="min-w-0 flex-1">
				<PipelineStrip
					{nodes}
					interactive={!touch}
					hook="data-filter-stage"
					picked={stageFilter}
					label="协作流程（点击按阶段筛选）"
					hint={(n) => `${n.title || n.label}${stageIds.includes(n.key) ? '\n点击只看这一步' : ''}`}
					on:pick={(e) => pickStage(e.detail)}
				/>
			</div>
			{#if stageFilter}
				<button type="button" class="deck-reset" on:click={() => pickStage(null)} data-filter-stage="all"
					>全部阶段</button
				>
			{/if}
		</div>
	{/if}
	<div class="dk-row deck-row" data-deck-crew={crewShown ? 'open' : 'folded'}>
		<span class="deck-label" aria-hidden="true"
			><span class="dk-code">乘组</span><span class="deck-count">{pad(crewCount)} 位</span></span
		>
		{#if !crewShown}
			<div class="flex min-w-0 flex-1 items-center gap-3">
				<CrewStack
					lead={{ status: lead.status }}
					members={members.map((m) => ({ name: m.name, role: m.role, status: m.status, runner: m.actualRunner ?? m.executor }))}
					max={8}
					size={24}
				/>
				<span class="min-w-0 truncate text-xs text-gray-500 dark:text-gray-400"
					>{members.map((m) => m.name).join(' · ')}</span
				>
				<button type="button" class="deck-reset ml-auto" aria-expanded="false" on:click={() => (crewOpen = true)} data-crew-expand
					>展开乘组</button
				>
			</div>
		{:else}
		<div class="dk-crew tm-fade-x min-w-0 flex-1" role="group" aria-label={touch ? '乘组（点开看详情）' : '乘组（点击按成员筛选）'}>
			<CrewCard
				name={lead.name}
				role="负责人"
				kind="lead"
				status={lead.status}
				runner="hermes"
				model={lead.model ?? ''}
				now={lead.now ?? ''}
				quiet
				size={30}
				picked={memberFilter === LEAD_LANE_ID}
				interactive={!touch}
				hitAttrs={{ 'data-filter-member': LEAD_LANE_ID }}
				on:select={() => dispatch('member', memberFilter === LEAD_LANE_ID ? null : LEAD_LANE_ID)}
			/>
			{#each members as m (m.name)}
				<CrewCard
					name={m.name}
					role={m.role}
					kind={avatarKind(m)}
					status={m.status}
					runner={m.actualRunner ?? m.executor}
					chosen={m.chosenRunner ?? m.executor}
					model={m.model ?? ''}
					effort={effortOf(m)}
					planned={!!m.planned}
					pause={!!m.pause}
					needsRunner={!!m.needsRunner}
					switchReason={switchReasonOf(m)}
					emoji={m.assistant?.emoji ?? ''}
					now={nowOf(m)}
					clock={!replay && crewTone(m.status) === 'run' && m.since ? elapsed($now - m.since) : ''}
					size={30}
					picked={memberFilter === m.name}
					interactive
					inspectable={!touch}
					hitAttrs={{ 'data-filter-member': m.name }}
					on:select={() => pickMember(m.name)}
					on:inspect={() => dispatch('inspectMember', m.name)}
				/>
			{/each}
		</div>
		{#if memberFilter && !touch}
			<button type="button" class="deck-reset" on:click={() => dispatch('member', null)} data-filter-member="all"
				>全部成员</button
			>
		{:else if collapsible}
			<button type="button" class="deck-reset" aria-expanded="true" on:click={() => (crewOpen = false)} data-crew-expand
				>收起</button
			>
		{/if}
		{/if}
	</div>
</section>

<style>
	.deck-row {
		display: flex;
		min-width: 0;
		align-items: flex-start;
		gap: 0.75rem;
	}
	.deck-label {
		display: flex;
		flex: none;
		width: 2.9rem;
		flex-direction: column;
		gap: 0.3rem;
		padding-top: 0.1rem;
	}
	.deck-count {
		font: 10.5px/1 var(--font-mono);
		color: hsl(var(--tm-muted));
	}
	.deck-reset {
		flex: none;
		align-self: center;
		border-radius: 9999px;
		padding: 0.2rem 0.6rem;
		font-size: 11px;
		font-weight: 500;
		color: hsl(var(--sc-hue));
		border: 1px solid hsl(var(--sc-hue) / 0.3);
		background: hsl(var(--sc-hue) / 0.06);
	}
	.deck-reset:hover {
		border-color: hsl(var(--sc-hue) / 0.55);
	}
	@media (max-width: 767px) {
		.deck-row {
			flex-direction: column;
			align-items: stretch;
			gap: 0.45rem;
		}
		.deck-label {
			width: auto;
			flex-direction: row;
			align-items: baseline;
			gap: 0.5rem;
		}
		.deck-row :global(.dk-crew) {
			width: 100%;
			grid-auto-columns: minmax(11.5rem, 62%);
		}
	}
</style>
