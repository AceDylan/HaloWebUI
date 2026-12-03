<script lang="ts">
	// The seats: reusable line-ups (runner, what it switches to, model, effort) the three
	// profiles' steps point at. Editing one moves every step that uses it; one still in use
	// cannot go, and the row says where it is used (each place opens its step).
	import { createEventDispatcher, tick } from 'svelte';
	import type { WorkPresetKey, WorkRunnerOption, WorkStrategy } from '$lib/apis/hermes';
	import {
		addSeat,
		capsOf,
		modelEffortText,
		removeSeat,
		runnerFamily,
		RUNNER_STATE_LABELS,
		SEAT_LABEL_MAX,
		seatLabelError,
		seatUsage,
		updateSeat
	} from '$lib/utils/work-strategy';
	import WorkRunnerFields from './WorkRunnerFields.svelte';

	export let strategy: WorkStrategy;
	export let runners: WorkRunnerOption[] = [];
	export let open: Record<string, boolean> = {};
	/** seats with an unsaved change */
	export let dirty: Set<string> = new Set();
	export let max = 24;
	export let disabled = false;

	const dispatch = createEventDispatcher<{
		change: WorkStrategy;
		jump: { preset?: WorkPresetKey; jump: string };
	}>();

	$: usage = seatUsage(strategy);
	let card: HTMLElement;

	const create = async () => {
		const first = runners[0]?.name ?? 'officlaude';
		const { strategy: next, id } = addSeat(strategy, {
			runner: first,
			fallback: [],
			model: '',
			effort: '',
			on_fail: 'fallback'
		});
		open = { ...open, [id]: true };
		dispatch('change', next);
		await tick();
		card?.querySelector<HTMLInputElement>(`[data-seat="${id}"] input[data-seat-label]`)?.select();
	};
	const placeName = (where: string) => {
		const [profile, ...rest] = where.split(' · ');
		const short = { 默认工作流: '默认', 深度多模型: '深度', 快速精简: '快速' }[profile] ?? profile;
		return `${short} · ${rest.join(' · ')}`;
	};
</script>

<section
	class="glass-item hr-card ws-card"
	data-section="work-seats"
	data-jump="work-seats"
	bind:this={card}
>
	<header class="hr-card-head">
		<div class="hr-card-heading">
			<h3 class="hr-card-title">
				席位
				<span class="hr-tag">三档共用 · {strategy.seats.length} 个</span>
				{#if dirty.size}<span class="hr-tag hr-tag-warn">未保存</span>{/if}
			</h3>
			<p class="hr-card-hint">一组可复用的分工。环节选了席位，改席位就改了所有用它的环节。</p>
		</div>
		<button
			type="button"
			class="hr-mini-btn hr-nowrap"
			data-add-seat
			disabled={disabled || strategy.seats.length >= max}
			title={strategy.seats.length >= max ? `最多 ${max} 个席位` : ''}
			on:click={create}>新建席位</button
		>
	</header>
	<div class="ws-rows">
		{#each strategy.seats as seat (seat.id)}
			{@const uses = usage[seat.id] ?? []}
			{@const caps = capsOf(runners, seat.runner)}
			{@const state = caps?.status?.state ?? 'unknown'}
			{@const isOpen = Boolean(open[seat.id])}
			{@const labelProblem = seatLabelError(seat.label, strategy.seats, seat.id)}
			<div
				class="ws-row"
				data-seat={seat.id}
				data-jump="work-seat:{seat.id}"
				data-open={isOpen ? '' : undefined}
				data-dirty={dirty.has(seat.id) ? '' : undefined}
				data-problem={labelProblem ? '' : undefined}
			>
				<button
					type="button"
					class="ws-row-sum"
					aria-expanded={isOpen}
					on:click={() => (open = { ...open, [seat.id]: !isOpen })}
				>
					<span class="ws-row-name">
						<span class="ws-row-title">{seat.label || '（未命名）'}</span>
						<span class="ws-row-hint">{uses.length ? `${uses.length} 处在用` : '没在用'}</span>
					</span>
					<span class="ws-row-val">
						<span class="ws-who">
							<span class="ws-state" data-state={state} title={RUNNER_STATE_LABELS[state] ?? ''}
							></span>
							<span class="hr-dot" data-family={runnerFamily(caps)} aria-hidden="true"></span>
							<span class="ws-who-name">{seat.runner}</span>
							{#if seat.model || seat.effort}<span class="ws-who-model"
									>{modelEffortText(seat.model, seat.effort)}</span
								>{/if}
							{#if seat.on_fail === 'pause'}<span class="hr-tag">暂停问我</span>{/if}
						</span>
						{#if seat.fallback.length && seat.on_fail !== 'pause'}
							<span class="ws-who-chain">› {seat.fallback.join(' › ')}</span>
						{/if}
					</span>
					<span class="hr-chev" aria-hidden="true"></span>
				</button>
				{#if isOpen}
					<div class="ws-row-edit">
						<label class="ws-f ws-f-wide">
							<span class="ws-f-k">名称</span>
							<span class="ws-f-v">
								<input
									class="glass-input hr-select ws-select"
									data-seat-label
									aria-label="席位名称"
									maxlength={SEAT_LABEL_MAX + 4}
									value={seat.label}
									{disabled}
									on:input={(e) =>
										dispatch(
											'change',
											updateSeat(strategy, seat.id, { label: e.currentTarget.value })
										)}
								/>
							</span>
							{#if labelProblem}<span class="ws-f-note" data-state="down">{labelProblem}</span>{/if}
						</label>
						<WorkRunnerFields
							value={seat}
							{runners}
							label={seat.label}
							{disabled}
							on:change={(e) => dispatch('change', updateSeat(strategy, seat.id, e.detail))}
						/>
						<div class="ws-uses">
							<span class="ws-f-k">在用</span>
							{#if uses.length}
								<span class="ws-uses-list">
									{#each uses as place (place.where)}
										<button
											type="button"
											class="ws-use"
											on:click={() => dispatch('jump', { preset: place.preset, jump: place.jump })}
											>{placeName(place.where)}</button
										>
									{/each}
								</span>
							{:else}
								<span class="ws-f-note">还没有环节用它</span>
							{/if}
						</div>
						<div class="ws-seatline">
							<p class="ws-f-note">
								{uses.length
									? `还有 ${uses.length} 处在用，先把它们换成别的席位或自定义才能删除`
									: '没有环节在用，可以删除'}
							</p>
							<button
								type="button"
								class="hr-mini-btn hr-danger"
								data-delete-seat={seat.id}
								disabled={disabled || uses.length > 0}
								on:click={() => dispatch('change', removeSeat(strategy, seat.id))}>删除席位</button
							>
						</div>
					</div>
				{/if}
			</div>
		{/each}
	</div>
</section>
