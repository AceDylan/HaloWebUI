<script lang="ts">
	// The star-core route map in the page head: every lane (a primary, then what it falls back
	// to) at a glance, grouped by the tab that edits it and drawn from the drafts, so it shows
	// unsaved edits. A lane is a button: it opens its tab at the block that edits it. Only the
	// main chat model is lit; a lane with an unsaved change carries an amber tick.
	import { createEventDispatcher } from 'svelte';
	import type {
		HermesAgyPrefs,
		HermesRouting,
		WorkRunnerOption,
		WorkStrategy,
		WorkWorkflowConfig
	} from '$lib/apis/hermes';
	import { capsOf, strategyFlowSummary } from '$lib/utils/work-strategy';
	import {
		WORK_PRESET_INFO,
		WORK_PRESET_KEYS,
		effortLabel,
		modelFamily,
		modelLabel,
		runnerLabel,
		workFlowSummary,
		type AgyDraft,
		type WorkFlowSummaryItem
	} from '$lib/utils/hermes-routing';
	import { hermesTabLabel, type HermesTab } from '$lib/utils/hermes-routing-nav';

	export let draft: HermesRouting;
	export let agyDraft: AgyDraft | null = null;
	export let agyPrefs: HermesAgyPrefs | null = null;
	export let uiChain: string[] = [];
	export let workDraft: WorkWorkflowConfig | null = null;
	/** the /work strategy draft (version 2): the lanes follow it, seats resolved */
	export let strategy: WorkStrategy | null = null;
	/** the runners' state (a runner that is down or out of quota reads so on its step) */
	export let workRunners: WorkRunnerOption[] = [];
	/** lanes with an unsaved change */
	export let changed: Set<string> = new Set();
	/** the tab open below: its group reads as the current one */
	export let current: HermesTab = 'chat';

	const dispatch = createEventDispatcher<{ jump: string }>();

	type ModelLane = {
		kind: 'model';
		key: string;
		title: string;
		primary: string;
		chain: string[];
		empty: string;
		label?: (id: string) => string;
		/** the model that answers right now: the only lit node on the map */
		live?: boolean;
		meta?: { k: string; v: string; unit?: string };
		warn?: string;
	};
	type WorkLane = { kind: 'work'; key: string; title: string; steps: WorkFlowSummaryItem[] };
	type Group = { tab: HermesTab; lanes: (ModelLane | WorkLane)[] };

	const WORK_LANE_KEYS = { default: 'work', deep: 'work-deep', fast: 'work-fast' } as const;

	const groupsOf = (
		r: HermesRouting,
		a: AgyDraft | null,
		prefs: HermesAgyPrefs | null,
		ui: string[],
		work: WorkWorkflowConfig | null,
		plan: WorkStrategy | null
	): Group[] => {
		const chat: ModelLane = {
			kind: 'model',
			key: 'chat',
			title: '对话',
			primary: r.main,
			chain: r.fallback,
			empty: '',
			live: true,
			meta: r.reasoning_effort ? { k: '思考', v: effortLabel(r.reasoning_effort) } : undefined,
			warn: r.fallback.length ? '' : '没有兜底，主模型挂了就没人回答'
		};
		const background: ModelLane[] = [
			{
				kind: 'model',
				key: 'delegation',
				title: '子代理',
				primary: r.delegation.model,
				chain: r.delegation.fallback,
				empty: '跟随主模型'
			},
			{
				kind: 'model',
				key: 'media',
				title: '媒体识别',
				primary: r.media.model,
				chain: [],
				empty: '不走首选',
				meta: { k: '超时', v: `${r.media.timeout ?? '—'}`, unit: '秒' }
			}
		];
		if (a) {
			background.push(
				{
					kind: 'model',
					key: 'card',
					title: '回答卡片',
					primary: a.card_model,
					chain: a.card_model ? ['agy'] : [],
					empty: runnerLabel('agy'),
					label: (id: string) => (id === 'agy' ? runnerLabel('agy') : id),
					warn: a.card_model && prefs && !prefs.card.signed_in ? '未登录，实际走网关' : ''
				},
				{
					kind: 'model',
					key: 'ui',
					title: '界面任务',
					primary: ui[0] ?? '',
					chain: ui.slice(1),
					empty: '—',
					label: (id: string) =>
						id === 'offiagy' && a.offiagy_model
							? `${runnerLabel(id)} · ${a.offiagy_model}`
							: runnerLabel(id)
				}
			);
		}
		const groups: Group[] = [
			{ tab: 'chat', lanes: [chat] },
			{ tab: 'background', lanes: background }
		];
		if (plan || work) {
			groups.push({
				tab: 'work',
				lanes: WORK_PRESET_KEYS.map((preset) => ({
					kind: 'work' as const,
					key: WORK_LANE_KEYS[preset],
					title: WORK_PRESET_INFO[preset].laneTitle,
					steps: plan
						? strategyFlowSummary(plan, preset)
						: workFlowSummary(work as WorkWorkflowConfig, preset)
				}))
			});
		}
		return groups;
	};

	$: groups = groupsOf(draft, agyDraft, agyPrefs, uiChain, workDraft, strategy);
	/** a step whose runner is down or out of quota (the first runner of 「a + b」 counts) */
	const stepTrouble = (runner: string, runners: WorkRunnerOption[]) => {
		const state = capsOf(runners, runner.split(' ')[0])?.status?.state;
		return state === 'down' || state === 'quota' ? state : undefined;
	};
	const nodeLabel = (lane: ModelLane, id: string) => (lane.label ? lane.label(id) : modelLabel(id));
</script>

<div class="hr-map glass-item" data-route-map>
	{#each groups as group (group.tab)}
		<div
			class="hr-map-group"
			data-map-group={group.tab}
			data-current={current === group.tab ? '' : undefined}
		>
			<div class="hr-map-cap" aria-hidden="true">{hermesTabLabel(group.tab)}</div>
			{#each group.lanes as lane (lane.key)}
				<button
					type="button"
					class="hr-lane"
					data-lane={lane.key}
					data-dirty={changed.has(lane.key) ? '' : undefined}
					title="到「{hermesTabLabel(group.tab)}」修改{changed.has(lane.key)
						? '（有未保存的改动）'
						: ''}"
					on:click={() => dispatch('jump', lane.key)}
				>
					<span class="hr-lane-title">{lane.title}</span>
					<span class="hr-lane-track">
						{#if lane.kind === 'work'}
							{#each lane.steps as step, index (step.key)}
								{#if index > 0}<span class="hr-beam" aria-hidden="true"></span>{/if}
								<span
									class="hr-step"
									data-model={step.runner}
									data-fixed={step.fixed ? '' : undefined}
									data-trouble={stepTrouble(step.runner, workRunners)}
								>
									<span class="hr-step-k">{step.title}</span>
									{#if !step.fixed}<span class="hr-step-v">{step.runner}</span>{/if}
								</span>
							{/each}
						{:else}
							<span
								class="hr-node hr-core"
								class:hr-follow={!lane.primary}
								data-live={lane.live && lane.primary ? '' : undefined}
							>
								{#if lane.live && lane.primary}<span class="hr-orbit" aria-hidden="true"
									></span>{/if}
								<span
									class="hr-dot"
									class:hr-dot-follow={!lane.primary}
									data-family={modelFamily(lane.primary)}
									aria-hidden="true"
								></span>{lane.primary ? nodeLabel(lane, lane.primary) : modelLabel('', lane.empty)}
							</span>
							{#each lane.chain as id (id)}
								<span class="hr-beam" aria-hidden="true"></span>
								<span class="hr-node" data-model={id}>
									<span class="hr-dot" data-family={modelFamily(id)} aria-hidden="true"
									></span>{nodeLabel(lane, id)}
								</span>
							{/each}
							{#if lane.warn}
								<span class="hr-lane-warn">{lane.warn}</span>
							{/if}
							{#if lane.meta}
								<span class="hr-lane-meta"
									>{lane.meta.k} <b>{lane.meta.v}</b>{lane.meta.unit
										? ` ${lane.meta.unit}`
										: ''}</span
								>
							{/if}
						{/if}
					</span>
				</button>
			{/each}
		</div>
	{/each}
</div>
