<script lang="ts">
	import '$lib/components/teams/teams.css';
	import './starcore.css';
	import {
		allThrough,
		currentStep,
		pad2,
		stepPosition,
		STEP_STATE_LABEL,
		type RunKind,
		type RunStep,
		type RunTone
	} from './run-model';

	/**
	 * The energy rail of a run: one node per step, the hairline between two filling with the
	 * mode's hue once the step before is done. Wide, every step has its name (and on a page its
	 * note under it); narrow — the width it needs grows with the steps — it draws the nodes only and
	 * says under them which step of how many it is at and what that step is called, or, once
	 * through, which steps it went through. Styles: starcore.css (.sc-rail).
	 */
	export let steps: RunStep[] = [];
	export let tone: RunTone = 'moving';
	export let kind: RunKind | null = null;
	export let size: 'card' | 'page' = 'card';
	/** What the list is (for assistive tech): 「精答的进度」. */
	export let label = '进度';
	/** The summary line whatever the width (a folded console). */
	export let dense = false;
	/** An extra attribute on each step, set to its key (a page's own hook: data-answer-stage). */
	export let hook: string | null = null;
	/** Extra attributes on the list itself. */
	export let listAttrs: Record<string, string | boolean | undefined> = {};

	// The width a labelled rail needs (CJK about 12px a character at 12px, Latin about 7, plus
	// the node, the gaps and the shortest hairline): the container-query bands go by this, as a
	// number of "typical" steps, so long labels (交给 officlaude) fold earlier than short ones.
	const labelWidth = (text: string) =>
		[...text].reduce((w, ch) => w + (/[\u2E80-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]/.test(ch) ? 12 : 6.8), 0);
	$: needed = steps.reduce((sum, s) => sum + labelWidth(s.label) + 44 + (s.meter ? 44 : 0), 0);
	$: band = Math.max(1, Math.min(8, Math.max(steps.length, Math.ceil(needed / 92))));
	$: current = currentStep(steps);
	$: position = stepPosition(steps);
	$: through = allThrough(steps);
	$: ended = current && (current.state === 'failed' || current.state === 'stopped');
	const describe = (s: RunStep) =>
		[
			`${s.label}：${STEP_STATE_LABEL[s.state]}`,
			s.meter ? `${s.meter.done}/${s.meter.total}` : '',
			s.note ?? ''
		]
			.filter(Boolean)
			.join('，');
	const hint = (s: RunStep) =>
		`${s.label}${s.state === 'skipped' ? '（已跳过）' : s.state === 'failed' || s.state === 'stopped' ? `（${STEP_STATE_LABEL[s.state]}）` : ''}${s.note ? ` · ${s.note}` : ''}`;
	// segments of a count: lit as far as it got; the unit at work glows while the step works
	const segments = (s: RunStep) =>
		s.meter && s.meter.total > 0 && s.meter.total <= 10
			? Array.from({ length: s.meter.total }, (_, i) =>
					i < (s.meter?.done ?? 0)
						? 'on'
						: s.state === 'active' && s.meter?.current && i === s.meter.current - 1
							? 'now'
							: 'off'
				)
			: null;
	$: valueText = current
		? position.index
			? `第 ${position.index} 步，共 ${position.total} 步：${current.label}（${STEP_STATE_LABEL[current.state]}）`
			: `共 ${position.total} 步，还没开始`
		: '';
</script>

<div
	class="sc-rail"
	data-size={size}
	data-n={band}
	data-tone={tone}
	data-sc-kind={kind || undefined}
	data-dense={dense || undefined}
	style="--sc-n: {Math.max(1, steps.length)}"
	data-sc-rail
>
	<span
		class="sr-only"
		role="progressbar"
		aria-label={label}
		aria-valuemin={0}
		aria-valuemax={position.total}
		aria-valuenow={position.index}
		aria-valuetext={valueText}
	/>
	<ol class="sc-rail-list" aria-label={label} {...listAttrs}>
		{#each steps as step, i (step.key)}
			<li
				class="sc-step"
				data-step={step.key}
				data-state={step.state}
				aria-current={step.state === 'active' ? 'step' : undefined}
				aria-label={describe(step)}
				title={hint(step)}
				{...(hook ? { [hook]: step.key } : {})}
			>
				<span class="sc-node" aria-hidden="true">
					{#if step.state === 'done'}
						<svg viewBox="0 0 12 12" fill="none"
							><path d="m2.4 6.3 2.3 2.3 4.9-5.1" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" /></svg
						>
					{:else if step.state === 'failed'}
						<svg viewBox="0 0 12 12" fill="none"
							><path d="m3.4 3.4 5.2 5.2m0-5.2-5.2 5.2" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" /></svg
						>
					{:else if step.state === 'stopped'}
						<i class="sc-node-pause" />
					{:else if step.state === 'active'}
						<i class="sc-node-core" /><i class="sc-node-orbit" />
					{:else if step.state === 'skipped'}
						<i class="sc-node-dash" />
					{/if}
				</span>
				<span class="sc-step-text">
					<span class="sc-step-label" data-step-label>{step.label}</span>
					{#if step.meter}
						<span class="sc-meter" data-step-meter="{step.meter.done}/{step.meter.total}" aria-hidden="true">
							{#if segments(step)}
								{#each segments(step) ?? [] as seg}<i data-seg={seg} />{/each}
							{:else}
								<span class="sc-meter-text">{step.meter.done}/{step.meter.total}</span>
							{/if}
						</span>
					{/if}
					{#if size === 'page' && step.note}
						<span class="sc-step-note" data-step-note>{step.note}</span>
					{/if}
				</span>
				{#if i < steps.length - 1}
					<span
						class="sc-link"
						data-lit={step.state === 'done' || step.state === 'skipped' || undefined}
						data-charge={step.state === 'active' || undefined}
						aria-hidden="true"
						><i class="sc-link-fill" />{#if step.state === 'active'}<i class="sc-link-glint" />{/if}</span
					>
				{/if}
			</li>
		{/each}
	</ol>
	{#if steps.length}
		<p class="sc-rail-sum" aria-hidden="true" data-sc-rail-summary>
			<span class="sc-pos">{pad2(position.index)}/{pad2(position.total)}</span>
			{#if through}
				<span class="sc-sum-steps"
					>{#each steps.filter((s) => s.state === 'done') as s, i (s.key)}{#if i}<span class="sc-sum-sep">·</span>{/if}<b>{s.label}</b>{/each}</span
				>
			{:else if current}
				<span class="sc-sum-label">{current.label}</span>
				{#if ended}<span class="sc-sum-state">{STEP_STATE_LABEL[current.state]}</span>{/if}
				{#if current.note}<span class="sc-sum-note">{current.note}</span>
				{:else if current.meter}<span class="sc-meter-text">{current.meter.done}/{current.meter.total}</span>{/if}
			{/if}
		</p>
	{/if}
</div>
