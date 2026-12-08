<script lang="ts">
	import { afterUpdate, createEventDispatcher, onDestroy, tick } from 'svelte';

	import './deck.css';
	import './track.css';
	import type { ConclusionEntry, LiveTask, TeamDeployState, TeamStage } from '$lib/apis/teams';
	import RunSigil from '$lib/components/starcore/RunSigil.svelte';
	import { now } from '../clock';
	import type { TaskState } from '../model';
	import DeckPanel from './DeckPanel.svelte';
	import TrackGauge from './TrackGauge.svelte';
	import TrackPod from './TrackPod.svelte';
	import { layerPipeline, taskStep, type PipeState, type WorkStrategy } from './deck';
	import {
		podClock,
		podProgress,
		podTone,
		relatedTasks,
		relationOf,
		trackEnd,
		trackGauge,
		trackStations,
		trackWaves
	} from './track';

	/**
	 * 任务航线: the team's run as one vertical energy spine — the lead on top, then the tasks in
	 * waves (what may run side by side), then the stations after them (整理结论 → 验收 → 独立审查 →
	 * 发布 → 归档) and, once it is all over, a closing ring. A pod picked filters the log to its task;
	 * a pod pointed at or focused lights what it waits on and what waits on it (no wires drawn). It
	 * reads every figure off the team's own data (track.ts), and moves only when told it may.
	 */
	export let tasks: LiveTask[] = [];
	export let states: Map<string, TaskState> = new Map();
	/** the plan's layers (task keys), when it has them */
	export let layers: string[][] | null = null;
	export let members: { name: string; role?: string; [k: string]: unknown }[] = [];
	export let lead: { name: string; status: string; model?: string; now?: string };
	/** the log shows the lead's coordination only */
	export let leadPicked = false;
	/** the task the log is filtered to */
	export let selected: string | null = null;
	export let stage: TeamStage | null = null;
	export let conclusion: ConclusionEntry | null = null;
	export let deploy: TeamDeployState | null = null;
	export let strategy: WorkStrategy | null = null;
	/** a project team that releases on its own once done */
	export let ships = false;
	export let phase = 'running';
	export let stopped = false;
	/** what each member is doing now (its latest activity), for a running pod without a stage line */
	export let activity: Map<string, { text: string }> = new Map();
	/** what a task needs from you: its question, why it failed, a runner to pick */
	export let needs: Map<string, { kind: 'reply' | 'fail' | 'runner'; text: string }> = new Map();
	export let replay = false;
	/** ambient motion allowed */
	export let motion = false;
	/** keep the task at work in view */
	export let follow = true;
	/** bring a pod into view and pulse it once (the log asked for it): bump `n` to ask again */
	export let pulse: { id: string; n: number } | null = null;
	/** the closing ring's words (「全部完成 · 用时 51m」) */
	export let endText = '';

	const dispatch = createEventDispatcher<{
		select: string | null;
		inspect: string;
		lead: void;
		need: { id: string; kind: 'reply' | 'fail' | 'runner' };
	}>();

	let scrollEl: HTMLDivElement | null = null;
	let hoverId: string | null = null;
	let flashId: string | null = null;
	let flashTimer: ReturnType<typeof setTimeout> | null = null;

	$: byId = new Map(tasks.map((t) => [t.id, t]));
	$: keyOf = new Map(tasks.map((t) => [t.id, t.key]));
	$: memberOf = new Map(members.map((m) => [m.name, m]));
	$: waves = trackWaves(tasks, states, layers);
	$: gauge = trackGauge(tasks, states, waves);
	// the step names as the chain says them (审阅 → 修复·1 → 复审·1 …), only for tasks that have a step
	$: stepNames = (() => {
		const out = new Map<string, string>();
		for (const n of layerPipeline(tasks, states)) {
			if (n.taskIds?.length !== 1) continue;
			const t = byId.get(n.taskIds[0]);
			if (t && taskStep(t)) out.set(t.id, n.label);
		}
		for (const t of tasks) if (!out.has(t.id) && taskStep(t)) out.set(t.id, taskStep(t)?.label ?? '');
		return out;
	})();
	$: running = new Map((stage?.running ?? []).map((l) => [l.key, l]));
	$: focus = hoverId ?? selected;
	$: rel = relatedTasks(tasks, focus);
	$: stations = trackStations({ stage, conclusion, deploy, strategy, ships, replay, stopped });
	$: end = replay ? null : trackEnd({ phase, stopped, deploy, stations });
	$: leadTone = (
		lead.status === 'done' ? 'done' : ['running', 'coordinating', 'waiting_user'].includes(lead.status) ? 'live' : 'idle'
	) as 'done' | 'live' | 'idle';

	type Spine = 'lit' | 'charge' | 'user' | 'fail' | 'dim';
	const SPINE: Record<PipeState, Spine> = {
		done: 'lit',
		skipped: 'lit',
		active: 'charge',
		waiting: 'user',
		failed: 'fail',
		stopped: 'dim',
		pending: 'dim'
	};
	$: leadSpine = (waves[0] && waves[0].state !== 'pending' ? 'lit' : stopped || replay ? 'dim' : 'charge') as Spine;
	$: lastRow = end ? 'end' : stations.length ? `st-${stations.length - 1}` : `w-${waves.length - 1}`;
	const hhmm = (ts: number | null) => {
		if (!ts) return '';
		const d = new Date(ts * 1000);
		return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
	};
	const STATION_WORD: Partial<Record<PipeState, string>> = {
		done: '完成',
		active: '进行中',
		failed: '失败',
		stopped: '已中断',
		skipped: '跳过',
		pending: '待开始'
	};
	const STEP_SHORT: Record<string, string> = {
		merge: '合并',
		push: '推送',
		ci: 'CI',
		deploy: '部署',
		cleanup: '清理',
		verify: '核实'
	};

	// reactive, so every pod is redrawn when anything it reads changes (focus, states, the clock)
	$: podProps = (id: string) => {
		const t = byId.get(id) as LiveTask;
		const s = states.get(id);
		const line = running.get(t.key);
		const sub = s?.sub_status ?? '';
		return {
			task: t,
			state: s,
			member: memberOf.get(t.member) ?? null,
			step: stepNames.get(id) ?? '',
			deps: t.parents
				.filter((p) => byId.has(p))
				.map((p) => ({ id: p, key: keyOf.get(p) ?? p, open: !['done', 'archived'].includes(states.get(p)?.status ?? '') })),
			clock: podClock(t, s, keyOf, states, $now, replay),
			now:
				sub === 'running' || sub === 'review'
					? (!replay && line?.text) || activity.get(t.member)?.text || '开始执行…'
					: '',
			progress: !replay && (sub === 'running' || sub === 'review') ? podProgress(line, t.started_at, $now) : null,
			need: needs.get(id) ?? null,
			selected: selected === id,
			relation: relationOf(id, focus, rel),
			flash: flashId === id
		};
	};

	const find = (id: string) =>
		scrollEl?.querySelector(`[data-track-pod="${typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(id) : id}"]`) as HTMLElement | null;
	// scroll a pod into the track's own box (never the page: on a phone the track is the page)
	const reveal = (id: string, smooth = true) => {
		const el = find(id);
		if (!el || !scrollEl || !(scrollEl.scrollHeight > scrollEl.clientHeight + 1)) return false;
		const box = scrollEl.getBoundingClientRect();
		const r = el.getBoundingClientRect();
		if (r.top >= box.top + 8 && r.bottom <= box.bottom - 8) return true;
		const reduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
		scrollEl.scrollTo?.({ top: Math.max(0, scrollEl.scrollTop + r.top - box.top - box.height * 0.3), behavior: smooth && !reduced ? 'smooth' : 'auto' });
		return true;
	};
	const flash = async (id: string) => {
		await tick();
		if (!reveal(id)) find(id)?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
		flashId = id;
		if (flashTimer) clearTimeout(flashTimer);
		flashTimer = setTimeout(() => (flashId = null), 1200);
	};
	let lastPulse = 0;
	$: if (pulse && pulse.n !== lastPulse) {
		lastPulse = pulse.n;
		flash(pulse.id);
	}

	// follow the work: when the set of pods at work changes, bring the first into the track's view
	$: atWork = tasks.filter((t) => ['running', 'review', 'waiting_user'].includes(states.get(t.id)?.sub_status ?? '')).map((t) => t.id);
	let followed = '';
	afterUpdate(() => {
		const sig = atWork.join(',');
		if (!follow || replay || !sig || sig === followed) return;
		followed = sig;
		reveal(atWork[0]);
	});
	onDestroy(() => {
		if (flashTimer) clearTimeout(flashTimer);
	});
</script>

<DeckPanel
	code="TRACK · {String(tasks.length).padStart(2, '0')}"
	title="任务航线"
	class="mt h-full"
	label="任务航线"
	data-mission-track
	data-motion={motion || undefined}
>
	<svelte:fragment slot="meta">
		{#if tasks.length}<span class="mt-meta" data-track-meta>{waves.length} 波 · {gauge.done}/{tasks.length}</span>{/if}
	</svelte:fragment>
	<svelte:fragment slot="actions">
		<button
			type="button"
			role="switch"
			class="mt-follow"
			aria-checked={follow}
			title="开着时，正在执行的任务舱会自动滚进视野"
			on:click={() => (follow = !follow)}
			data-track-follow><i aria-hidden="true" />自动跟随</button
		>
	</svelte:fragment>

	{#if tasks.length}<TrackGauge {gauge} />{/if}
	<div class="mt-scroll tm-scroll" bind:this={scrollEl} data-track-scroll>
		<ol class="mt-spine" data-empty={!tasks.length || undefined} aria-label="任务航线">
			<li class="mt-row mt-lead" data-track-lead>
				<span class="mt-seg" data-spine={leadSpine} aria-hidden="true"><i /></span>
				<span class="mt-node" aria-hidden="true"><RunSigil kind="team" state={leadTone} size={26} /></span>
				<div class="mt-body">
					<button
						type="button"
						class="mt-lead-hit"
						aria-pressed={leadPicked}
						title={leadPicked ? '再点一次显示全部日志' : '只看负责人的协调'}
						on:click={() => dispatch('lead')}
						data-track-lead-filter
					>
						<span class="mt-lead-id"
							><span class="mt-lead-role">负责人</span><span class="mt-lead-name">{lead.name}</span>{#if lead.model}<span
									class="mt-lead-model">{lead.model}</span
								>{/if}</span
						>
						{#if lead.now}
							<span class="mt-lead-now"
								><i
									class="sc-lamp"
									data-tone={leadTone === 'live' ? 'moving' : leadTone === 'done' ? 'done' : 'waiting'}
									aria-hidden="true"
								/><span>{lead.now}</span></span
							>
						{/if}
					</button>
				</div>
			</li>

			{#each waves as w (w.index)}
				<li class="mt-row mt-wave" data-state={w.state} data-track-wave={w.index + 1} style="--mt-i: {Math.min(w.index, 5)}">
					{#if lastRow !== `w-${w.index}`}<span class="mt-seg" data-spine={SPINE[w.state]} aria-hidden="true"><i /></span>{/if}
					<span class="mt-node" aria-hidden="true">
						<span class="mt-hex" data-state={w.state}>
							<svg viewBox="0 0 20 20"><path d="M10 1.5 L17.36 5.75 L17.36 14.25 L10 18.5 L2.64 14.25 L2.64 5.75 Z" /></svg>
							<i class="mt-hex-core" />
							{#if w.state === 'active' || w.state === 'waiting'}<i class="mt-hex-orbit" />{/if}
						</span>
					</span>
					<div class="mt-body">
						<div class="mt-wave-head">
							<b class="mt-wave-tag">W{w.index + 1}</b>
							{#if w.startedAt && !replay}<span data-track-wave-time>{hhmm(w.startedAt)}</span>{/if}
							{#if w.ids.length > 1}<span class="mt-par" data-track-parallel>并行 ×{w.ids.length}</span>{/if}
							<span class="mt-rule" aria-hidden="true" />
						</div>
						<ul class="mt-pods" data-many={w.ids.length > 1 || undefined}>
							{#each w.ids as id (id)}
								{@const p = podProps(id)}
								<li data-tone={podTone(p.task, p.state)}>
									<TrackPod
										{...p}
										{motion}
										{replay}
										on:select={(e) => dispatch('select', selected === e.detail ? null : e.detail)}
										on:inspect={(e) => dispatch('inspect', e.detail)}
										on:jump={(e) => flash(e.detail)}
										on:need={(e) => dispatch('need', e.detail)}
										on:hover={(e) => (hoverId = e.detail)}
									/>
								</li>
							{/each}
						</ul>
					</div>
				</li>
			{:else}
				<li class="mt-row"><div class="mt-body mt-empty">计划里的任务会在这里排成航线。</div></li>
			{/each}

			{#each stations as s, i (s.key)}
				<li
					class="mt-row mt-station"
					data-state={s.state}
					data-station={s.key}
					data-verdict={s.verdict}
					data-track-station={s.key}
				>
					{#if lastRow !== `st-${i}`}<span class="mt-seg" data-spine={SPINE[s.state]} aria-hidden="true"><i /></span>{/if}
					<span class="mt-node" aria-hidden="true"><i class="mt-beacon" /></span>
					<div class="mt-body">
						<div class="mt-st-head">
							<span>{s.label}</span>
							<span class="mt-st-word">{STATION_WORD[s.state] ?? ''}</span>
						</div>
						<div class="mt-st-read">
							{#if s.steps?.length}
								<ul class="mt-steps" aria-label="发布步骤">
									{#each s.steps as n (n.key)}
										<li data-state={n.state} title="{n.label}{n.sub ? `：${n.sub}` : ''}" data-track-deploy-step={n.key}>
											<i aria-hidden="true" />{STEP_SHORT[n.key] ?? n.label}
										</li>
									{/each}
								</ul>
							{/if}
							{#if s.readout && !(s.steps?.length && s.state === 'done')}
								<span class="mt-st-text" title={s.title ?? s.readout}>{s.readout}</span>
							{/if}
							{#if s.sha}<span class="mt-sha" title="提交 {s.sha}">{s.sha}</span>{/if}
							{#if s.ciUrl}<a class="mt-ci" href={s.ciUrl} target="_blank" rel="noopener noreferrer" data-track-ci>CI ↗</a>{/if}
						</div>
					</div>
				</li>
			{/each}

			{#if end}
				<li class="mt-row mt-end" data-end={end} data-track-end={end}>
					<span class="mt-node" aria-hidden="true"
						><span class="mt-ring"
							><svg class="mt-ring-ticks" viewBox="0 0 30 30" fill="none"
								><circle cx="15" cy="15" r="14" stroke-dasharray="1 2.66" /></svg
							><svg class="mt-ring-icon" viewBox="0 0 12 12" fill="none">
								{#if end === 'done'}<path d="m2.4 6.3 2.3 2.3 4.9-5.1" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" />
								{:else if end === 'fail'}<path d="m3.4 3.4 5.2 5.2m0-5.2-5.2 5.2" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" />
								{:else}<path d="M4.3 3v6M7.7 3v6" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" />{/if}
							</svg></span
						></span
					>
					<div class="mt-body">
						<span class="mt-end-tag" aria-hidden="true">{end === 'done' ? 'ARRIVED' : end === 'fail' ? 'ABORTED' : 'HALTED'}</span>
						{end === 'done' ? '全部完成' : end === 'fail' ? '发布失败' : '已停止'}
						{#if endText}<span class="mt-end-time">{endText}</span>{/if}
					</div>
				</li>
			{/if}
		</ol>
	</div>
</DeckPanel>
