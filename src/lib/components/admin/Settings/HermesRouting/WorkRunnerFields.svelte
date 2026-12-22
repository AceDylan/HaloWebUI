<script lang="ts">
	// A runner and how one step runs it: the runner, the runners it switches to, the model and
	// thinking effort for this step, and what happens when it is down. What each runner can take
	// comes from the gateway's runners[] (model / effort per run, the model list, whether it can
	// review before release), never from its name, so a runner added later just shows up here.
	import { createEventDispatcher } from 'svelte';
	import type { WorkRunnerOption, WorkRunnerSettings } from '$lib/apis/hermes';
	import {
		canSetEffort,
		canSetModel,
		capsOf,
		modelError,
		runnerStateText,
		unfitReason,
		withRunner
	} from '$lib/utils/work-strategy';
	import ChainEditor from './ChainEditor.svelte';

	export let value: WorkRunnerSettings;
	export let runners: WorkRunnerOption[] = [];
	/** what the job needs: review before release (audit) or fix in the release pipeline */
	export let need: '' | 'audit' | 'pipeline' = '';
	/** the accessible names start with it: 「后端席 执行器」 */
	export let label = '';
	export let disabled = false;

	const dispatch = createEventDispatcher<{ change: WorkRunnerSettings }>();
	const emit = (next: WorkRunnerSettings) => dispatch('change', next);
	const pick = (e: Event) => (e.currentTarget as HTMLSelectElement | HTMLInputElement).value;

	$: caps = capsOf(runners, value.runner);
	$: names = runners.map((runner) => runner.name);
	// a runner that cannot do the job stays out of the chain's choices too
	$: chainNames = names.filter((name) => !unfitReason(capsOf(runners, name), need));
	$: modelOk = canSetModel(caps);
	$: effortOk = canSetEffort(caps);
	$: choices = caps?.model?.choices ?? [];
	$: freeText = Boolean(caps?.model?.free_text);
	$: modelProblem = modelError(value.model);
	$: listId = `wf-models-${label.replace(/\W/g, '')}-${value.runner}`;
</script>

<div class="ws-fields" data-runner-fields>
	<div class="ws-f">
		<span class="ws-f-k">执行器</span>
		<div class="ws-f-v">
			<span
				class="ws-state"
				data-state={caps?.status?.state ?? 'unknown'}
				title={caps?.status?.reason ?? ''}
			></span>
			<select
				class="glass-input hr-select ws-select"
				aria-label="{label} 执行器"
				value={value.runner}
				{disabled}
				on:change={(e) => emit(withRunner(value, pick(e), runners))}
			>
				{#each runners as runner (runner.name)}
					{@const unfit = unfitReason(runner, need)}
					<option value={runner.name} disabled={Boolean(unfit) && runner.name !== value.runner}>
						{runner.name}{runner.engine && runner.engine !== runner.name
							? ` · ${runner.engine}`
							: ''}{runnerStateText(runner)}{unfit ? ` · ${unfit}` : ''}
					</option>
				{/each}
			</select>
		</div>
		{#if caps?.status && caps.status.state !== 'ok'}
			<p class="ws-f-note" data-state={caps.status.state}>{caps.status.reason}</p>
		{/if}
		{#if unfitReason(caps, need)}
			<p class="ws-f-note" data-state="down">{unfitReason(caps, need)}</p>
		{/if}
	</div>

	<div class="ws-f">
		<span class="ws-f-k">模型</span>
		<div class="ws-f-v">
			{#if !modelOk}
				<select class="glass-input hr-select ws-select" aria-label="{label} 模型" disabled>
					<option>跟随它自己的设置</option>
				</select>
			{:else if freeText}
				<input
					class="glass-input hr-select ws-select ws-mono"
					aria-label="{label} 模型"
					list={listId}
					placeholder="留空 = 默认{caps?.default ? `（${caps.default}）` : ''}"
					value={value.model}
					{disabled}
					on:change={(e) => emit({ ...value, model: pick(e).trim() })}
				/>
				<datalist id={listId}>
					{#each choices as choice (choice.id)}
						<option value={choice.id}>{choice.name}</option>
					{/each}
				</datalist>
			{:else}
				<select
					class="glass-input hr-select ws-select"
					aria-label="{label} 模型"
					value={value.model}
					{disabled}
					on:change={(e) => emit({ ...value, model: pick(e) })}
				>
					<option value="">默认{caps?.default ? `（${caps.default}）` : ''}</option>
					{#each choices as choice (choice.id)}
						<option value={choice.id}>{choice.name === choice.id ? choice.id : choice.name}</option>
					{/each}
					{#if value.model && !choices.some((choice) => choice.id === value.model)}
						<option value={value.model}>{value.model}</option>
					{/if}
				</select>
			{/if}
		</div>
		{#if !modelOk}
			<p class="ws-f-note">{caps?.model?.how || '这个执行器不能按次指定模型'}</p>
		{:else if modelProblem}
			<p class="ws-f-note" data-state="down">{modelProblem}</p>
		{/if}
	</div>

	<div class="ws-f">
		<span class="ws-f-k">思考强度</span>
		<div class="ws-f-v">
			<select
				class="glass-input hr-select ws-select"
				aria-label="{label} 思考强度"
				value={effortOk ? value.effort : ''}
				disabled={disabled || !effortOk}
				on:change={(e) => emit({ ...value, effort: pick(e) })}
			>
				<option value="">{effortOk ? '默认' : '跟随它自己的设置'}</option>
				{#each effortOk ? (caps?.effort?.choices ?? []) : [] as effort (effort)}
					<option value={effort}>{effort}</option>
				{/each}
			</select>
		</div>
		{#if !effortOk}
			<p class="ws-f-note">{caps?.effort?.how || '这个执行器不能按次指定思考强度'}</p>
		{/if}
	</div>

	<div class="ws-f">
		<span class="ws-f-k">不可用时</span>
		<div class="ws-f-v">
			<div class="ws-seg" role="radiogroup" aria-label="{label} 不可用时">
				<button
					type="button"
					class="halo-wb-opt ws-seg-opt"
					role="radio"
					aria-checked={value.on_fail !== 'pause'}
					{disabled}
					on:click={() => emit({ ...value, on_fail: 'fallback' })}>自动切备用</button
				>
				<button
					type="button"
					class="halo-wb-opt ws-seg-opt"
					role="radio"
					aria-checked={value.on_fail === 'pause'}
					{disabled}
					on:click={() => emit({ ...value, on_fail: 'pause' })}>暂停问我</button
				>
			</div>
		</div>
	</div>

	<div class="ws-f ws-f-wide">
		<span class="ws-f-k">{value.on_fail === 'pause' ? '可选备用' : '备用顺序'}</span>
		<div class="ws-f-v">
			<ChainEditor
				compact
				label="{label} 备用"
				chain={value.fallback}
				models={chainNames}
				primary={value.runner}
				limit={Math.max(0, names.length - 1)}
				emptyText={value.on_fail === 'pause' ? '没有备用：停下等你处理' : '没有备用'}
				on:change={(e) => emit({ ...value, fallback: e.detail })}
			/>
		</div>
		<p class="ws-f-note">
			{value.on_fail === 'pause'
				? '不自动切换：停下来问你，你可以从这些备用里选一个接着跑'
				: '首选不可用时按顺序换，可以跨家族'}。额度用完按上面的「额度处理」走，这里的顺序就是手动选人时的推荐顺序
		</p>
	</div>
</div>
