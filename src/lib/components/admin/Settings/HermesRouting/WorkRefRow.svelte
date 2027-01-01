<script lang="ts">
	// One step's executor as a row: closed, who runs it and where that comes from (a seat, its
	// own settings, or inherited); open, pick a seat, set it up here, or follow what it inherits.
	// A seat is shared: editing it moves every step that uses it, so the row says how many.
	import { createEventDispatcher } from 'svelte';
	import type {
		WorkRunnerOption,
		WorkRunnerSettings,
		WorkSeat,
		WorkStepRef
	} from '$lib/apis/hermes';
	import {
		capsOf,
		customRef,
		modelEffortText,
		refKind,
		refProblem,
		resolveRef,
		runnerFamily,
		RUNNER_STATE_LABELS,
		type RefPlace
	} from '$lib/utils/work-strategy';
	import TrackRecord from '$lib/components/teams/TrackRecord.svelte';
	import WorkRunnerFields from './WorkRunnerFields.svelte';

	export let jump: string;
	export let title: string;
	export let hint = '';
	export let ref: WorkStepRef | null;
	export let seats: WorkSeat[] = [];
	export let runners: WorkRunnerOption[] = [];
	export let usage: Record<string, RefPlace[]> = {};
	/** null: must have its own executor; else what following means (「继承 规划」) and whose it is */
	export let inherit: { label: string; short: string; ref: WorkStepRef | null } | null = null;
	export let need: '' | 'audit' | 'pipeline' = '';
	export let open = false;
	export let dirty = false;
	/** why the step does not run in this profile (dimmed, still editable) */
	export let idle = '';
	export let disabled = false;
	/** a sub row (a substep under its main step) */
	export let sub = false;
	/** the /work step its 战绩 is read for; none for what runs outside the boards (the audit) */
	export let role = '';

	const dispatch = createEventDispatcher<{
		change: WorkStepRef | null;
		seat: string;
		saveAsSeat: WorkRunnerSettings;
	}>();

	$: kind = refKind(ref);
	$: shown = ref ?? inherit?.ref ?? null;
	$: resolved = resolveRef(shown, seats);
	$: caps = resolved ? capsOf(runners, resolved.runner) : undefined;
	$: state = caps?.status?.state ?? 'unknown';
	$: problem = ref ? refProblem(ref, seats, runners, need) : '';
	$: seatId = ref?.seat ?? '';
	$: seatUses = seatId ? (usage[seatId]?.length ?? 0) : 0;
	$: selectValue = kind === 'seat' ? `seat:${seatId}` : kind;
	/** a ref with its own settings (narrowed for the fields) */
	$: custom = ref && !ref.seat ? (ref as WorkRunnerSettings) : null;

	const choose = (e: Event) => {
		const value = (e.currentTarget as HTMLSelectElement).value;
		if (value === 'inherit') return dispatch('change', null);
		if (value.startsWith('seat:')) return dispatch('change', { seat: value.slice(5) });
		// own settings start from whoever runs it now
		const base: WorkRunnerSettings = resolved ?? {
			runner:
				runners.find(
					(runner) =>
						!refProblem(
							customRef({
								runner: runner.name,
								fallback: [],
								model: '',
								effort: '',
								on_fail: 'fallback'
							}),
							seats,
							runners,
							need
						)
				)?.name ??
				runners[0]?.name ??
				'',
			fallback: [],
			model: '',
			effort: '',
			on_fail: 'fallback'
		};
		dispatch('change', customRef({ ...base }));
	};
</script>

<div
	class="ws-row"
	class:ws-row-sub={sub}
	data-jump={jump}
	data-ref-row={jump}
	data-open={open ? '' : undefined}
	data-dirty={dirty ? '' : undefined}
	data-idle={idle ? '' : undefined}
	data-problem={problem ? '' : undefined}
>
	<button type="button" class="ws-row-sum" aria-expanded={open} on:click={() => (open = !open)}>
		<span class="ws-row-name">
			<span class="ws-row-title">{title}</span>
			{#if idle}
				<span class="ws-row-hint">{idle}</span>
			{:else if hint}
				<span class="ws-row-hint">{hint}</span>
			{/if}
		</span>
		<span class="ws-row-val">
			<span class="ws-src" data-src={kind}>
				{#if kind === 'seat'}
					席位 · {resolved?.seat?.label ?? seatId}
				{:else if kind === 'custom'}
					自定义
				{:else}
					{inherit?.short ?? '继承'}
				{/if}
			</span>
			{#if resolved}
				<span class="ws-who">
					<span class="ws-state" data-state={state} title={RUNNER_STATE_LABELS[state] ?? ''}></span>
					<span class="hr-dot" data-family={runnerFamily(caps)} aria-hidden="true"></span>
					<span class="ws-who-name">{resolved.runner}</span>
					{#if resolved.model || resolved.effort}<span class="ws-who-model"
							>{modelEffortText(resolved.model, resolved.effort)}</span
						>{/if}
					{#if resolved.on_fail === 'pause'}<span class="hr-tag">暂停问我</span>{/if}
				</span>
				{#if resolved.fallback.length && resolved.on_fail !== 'pause'}
					<span class="ws-who-chain">› {resolved.fallback.join(' › ')}</span>
				{/if}
			{:else if kind === 'seat'}
				<span class="ws-who ws-who-bad">席位不存在</span>
			{/if}
		</span>
		<span class="hr-chev" aria-hidden="true"></span>
	</button>
	{#if problem}
		<p class="ws-row-problem">{problem}</p>
	{/if}

	{#if open}
		<div class="ws-row-edit">
			<label class="ws-f ws-f-wide">
				<span class="ws-f-k">由谁做</span>
				<span class="ws-f-v">
					<select
						class="glass-input hr-select ws-select"
						aria-label="{title} 由谁做"
						value={selectValue}
						{disabled}
						on:change={choose}
					>
						{#if inherit}
							<option value="inherit">{inherit.label}</option>
						{/if}
						{#if seats.length}
							<optgroup label="席位（改席位，用它的环节一起变）">
								{#each seats as seat (seat.id)}
									{@const unfit = refProblem({ seat: seat.id }, seats, runners, need)}
									<option value="seat:{seat.id}" disabled={Boolean(unfit) && seat.id !== seatId}>
										{seat.label} — {seat.runner}{seat.model ? ` · ${seat.model}` : ''}{unfit
											? `（${unfit}）`
											: ''}
									</option>
								{/each}
							</optgroup>
						{/if}
						<option value="custom">自定义：只给这一步单独设置</option>
					</select>
				</span>
			</label>

			{#if role && resolved}
				<TrackRecord executor={resolved.runner} group="step:{role}" label={title} />
			{/if}

			{#if kind === 'seat' && resolved?.seat}
				<div class="ws-seatline">
					<p class="ws-f-note">
						用席位「{resolved.seat.label}」，共 {seatUses} 处在用；改这个席位，这 {seatUses} 处一起变。
					</p>
					<button
						type="button"
						class="hr-mini-btn"
						data-edit-seat={seatId}
						on:click={() => dispatch('seat', seatId)}>改席位「{resolved.seat.label}」</button
					>
				</div>
			{:else if custom}
				<WorkRunnerFields
					value={custom}
					{runners}
					{need}
					label={title}
					{disabled}
					on:change={(e) => dispatch('change', customRef(e.detail))}
				/>
				<div class="ws-seatline">
					<p class="ws-f-note">别的环节也想这么配？存成席位，以后改一处全跟着变。</p>
					<button
						type="button"
						class="hr-mini-btn"
						data-save-seat
						{disabled}
						on:click={() => custom && dispatch('saveAsSeat', custom)}>存成席位</button
					>
				</div>
			{:else if kind === 'inherit'}
				<p class="ws-f-note">
					{resolved
						? `跟着走：现在是 ${resolved.runner}${resolved.model ? ` · ${resolved.model}` : ''}`
						: inherit?.label}
				</p>
			{/if}
		</div>
	{/if}
</div>
