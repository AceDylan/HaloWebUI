<script lang="ts">
	// How the profile being edited would run, worked out by Hermes from the draft (nothing saved,
	// no model call): each step, who really starts it (a runner named in the command locks it),
	// what it switches to, where that comes from, and the runner's state now. A step opens the
	// place that edits it. A draft that would not save shows Hermes' own message and where.
	import { createEventDispatcher } from 'svelte';
	import type {
		WorkPreview,
		WorkPreviewResult,
		WorkPreviewStep,
		WorkRunnerOption,
		WorkScenario
	} from '$lib/apis/hermes';
	import {
		capsOf,
		modelEffortText,
		previewStepJump,
		runnerFamily,
		RUNNER_STATE_LABELS
	} from '$lib/utils/work-strategy';

	export let result: WorkPreviewResult | null = null;
	/** the last good preview, kept (dimmed) while the draft does not save */
	export let last: WorkPreview | null = null;
	export let loading = false;
	export let netError = '';
	export let scenario: WorkScenario = 'fullstack';
	export let named = '';
	export let scenarios: { value: WorkScenario; label: string }[] = [];
	export let runners: WorkRunnerOption[] = [];

	const dispatch = createEventDispatcher<{ jump: string; locate: string }>();

	const sourceText = (step: WorkPreviewStep) => {
		if (step.source === 'seat') return `席位 · ${step.seat_label}`;
		if (step.source === 'custom') return '自定义';
		if (step.source === 'inherit') return `继承 · ${step.inherits_label}`;
		if (step.source === 'author') return '原作者';
		if (step.source === 'auto') return '自动 · Claude 家族';
		return step.source;
	};
	const chainText = (step: WorkPreviewStep) => {
		if (step.on_fail === 'pause')
			return step.backup.length
				? `不可用就暂停问你（可选 ${step.backup.join('、')}）`
				: '不可用就暂停问你';
		return step.fallback.length ? `不行换 ${step.fallback.join(' › ')}` : '';
	};
	let showSkipped = false;
	let showFlow = false;
	$: ok = result?.ok ? result : last;
</script>

<section
	class="glass-item hr-card ws-preview"
	data-work-preview
	data-jump="work-preview"
	aria-busy={loading}
>
	<header class="ws-pv-head">
		<h3 class="hr-card-title">
			这一档怎么跑
			{#if loading}<span class="hr-tag" data-preview-loading>计算中…</span>{/if}
		</h3>
		{#if ok}
			<span class="ws-pv-count">{ok.steps.length} 步 · {ok.member_count} 位成员</span>
		{/if}
	</header>

	<div class="ws-pv-ctl">
		<div class="ws-seg ws-seg-sm" role="radiogroup" aria-label="预览哪种需求">
			{#each scenarios as item (item.value)}
				<button
					type="button"
					class="halo-wb-opt ws-seg-opt"
					role="radio"
					data-scenario={item.value}
					aria-checked={scenario === item.value}
					on:click={() => (scenario = item.value)}>{item.label.replace('需求', '')}</button
				>
			{/each}
		</div>
		<select
			class="glass-input hr-select ws-select ws-pv-named"
			aria-label="模拟命令点名执行器"
			value={named}
			on:change={(e) => (named = e.currentTarget.value)}
		>
			<option value="">不点名</option>
			{#each runners as runner (runner.name)}
				<option value={runner.name}>点名 {runner.name}</option>
			{/each}
		</select>
	</div>

	{#if netError}
		<p class="ws-alert" data-state="down" role="alert">预览没算出来：{netError}</p>
	{:else if result && !result.ok}
		<div class="ws-alert" data-state="down" role="alert" data-preview-error>
			<span>{result.error}</span>
			<button
				type="button"
				class="hr-mini-btn"
				on:click={() => dispatch('locate', result && !result.ok ? result.error : '')}>去改</button
			>
		</div>
	{/if}

	{#if ok}
		{#if ok.warnings.length}
			<ul class="ws-pv-warn" data-preview-warnings>
				{#each ok.warnings as warning (warning)}
					<li>{warning}</li>
				{/each}
			</ul>
		{/if}
		<ol class="ws-pv-steps" data-stale={result && !result.ok ? '' : undefined}>
			{#each ok.steps as step, index (`${step.task ?? step.step}-${index}`)}
				{@const caps = capsOf(runners, step.runner)}
				{@const chain = chainText(step)}
				<li>
					<button
						type="button"
						class="ws-pv-step"
						data-step={step.step}
						data-state={step.status.state}
						on:click={() => dispatch('jump', previewStepJump(step.step))}
					>
						<span class="ws-pv-no">{index + 1}</span>
						<span class="ws-pv-main">
							<span class="ws-pv-title">{step.title}</span>
							<span class="ws-pv-who">
								<span class="ws-state" data-state={step.status.state}></span>
								<span class="hr-dot" data-family={runnerFamily(caps)} aria-hidden="true"></span>
								<b>{step.runner || '按顺序挑'}</b>{#if step.model || step.effort}<span>
										· {modelEffortText(step.model, step.effort)}</span
									>{/if}
								{#if step.locked}<span class="hr-tag hr-tag-main">点名锁定</span>{/if}
							</span>
							<span class="ws-pv-meta">
								<span class="ws-src" data-src={step.source}>{sourceText(step)}</span>
								{#if chain}<span>{chain}</span>{/if}
								{#if step.status.state !== 'ok'}
									<span class="ws-pv-bad" data-state={step.status.state}
										>{RUNNER_STATE_LABELS[step.status.state]}：{step.status.reason}</span
									>
								{/if}
							</span>
						</span>
					</button>
				</li>
			{/each}
		</ol>
		{#if ok.skipped.length}
			<button
				type="button"
				class="ws-pv-skip-btn"
				aria-expanded={showSkipped}
				on:click={() => (showSkipped = !showSkipped)}
			>
				跳过 {ok.skipped.length} 步<span class="hr-chev" aria-hidden="true"></span>
			</button>
			{#if showSkipped}
				<ul class="ws-pv-skipped">
					{#each ok.skipped as item (item.step)}
						<li>
							<button type="button" on:click={() => dispatch('jump', previewStepJump(item.step))}>
								<b>{item.step_label}</b>{item.reason}
							</button>
						</li>
					{/each}
				</ul>
			{/if}
		{/if}
		<button
			type="button"
			class="ws-pv-flow"
			data-preview-flow
			aria-expanded={showFlow}
			title={showFlow ? '收起' : '展开整段流程'}
			on:click={() => (showFlow = !showFlow)}
			><span class="ws-pv-flow-text"><span class="ws-pv-flow-k">流程</span>{ok.flow}</span></button
		>
	{:else if !result && !netError}
		<p class="hr-note">读取中…</p>
	{/if}
</section>
