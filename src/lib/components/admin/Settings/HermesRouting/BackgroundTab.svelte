<script lang="ts">
	// 「后台任务」: the models that work behind a conversation — sub-agents, media recognition,
	// 「AGY 优先」 (the HTML card's offiagy model, where team UI tasks start, offiagy's model) and
	// the auxiliary tasks. The auxiliary tasks read as one line each (what runs it, what it falls
	// back to) and open to edit. The drafts belong to HermesRouting.svelte (`bind:`).
	import type { HermesAgyPrefs, HermesRouting } from '$lib/apis/hermes';
	import {
		AUX_TASKS,
		MEDIA_FOLLOW_MAIN,
		MEDIA_TIMEOUT_MAX,
		MEDIA_TIMEOUT_MIN,
		ROUTING_MAX_AUX_FALLBACKS,
		ROUTING_MAX_FALLBACKS,
		auxTaskLabel,
		isForeignModel,
		modelFamily,
		modelLabel,
		orderedAuxTasks,
		runnerLabel,
		type AgyDraft
	} from '$lib/utils/hermes-routing';
	import ModelPicker from './ModelPicker.svelte';
	import ChainEditor from './ChainEditor.svelte';

	export let draft: HermesRouting;
	export let agyDraft: AgyDraft | null = null;
	/** which auxiliary rows are open (the page opens one when it jumps to it) */
	export let auxOpen: Record<string, boolean> = {};
	export let modelIds: string[] = [];
	export let mediaModelIds: string[] = [];
	export let agyPrefs: HermesAgyPrefs | null = null;
	export let agyError = '';
	export let agyRefreshing = false;
	export let uiChain: string[] = [];
	/** auxiliary tasks with an unsaved change */
	export let auxChanged: Set<string> = new Set();
	export let mediaTimeoutInvalid = false;
	export let setDelegation: (id: string) => void;
	export let setAux: (task: string, id: string) => void;
	export let loadAgy: () => void;
	export let refreshAgyModels: () => void;

	$: delegationPrimary = draft.delegation.model || draft.main;
	$: auxTasks = orderedAuxTasks(Object.keys(draft.auxiliary));
	$: auxCustomCount = auxTasks.filter((task) => Boolean(draft.auxiliary[task]?.model)).length;
	$: allOpen = auxTasks.length > 0 && auxTasks.every((task) => auxOpen[task]);
	$: agyModels = agyPrefs?.teams.offiagy_models ?? [];
	$: agyModelsAt = agyPrefs?.teams.offiagy_models_at ?? 0;
	$: agyModelsError = agyPrefs?.teams.offiagy_models_error ?? '';
	$: agyChoices = agyPrefs?.teams.ui_choices ?? [];

	// a saved model the list does not have (listing failed, or set by hand) stays selectable
	const modelOptions = (list: { id: string; name: string }[], current: string) =>
		current && !list.some((m) => m.id === current)
			? [{ id: current, name: current }, ...list]
			: list;

	const clockText = (at: number) => {
		const d = new Date(at * 1000);
		const pad = (n: number) => String(n).padStart(2, '0');
		return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
	};

	const toggleAux = (task: string) => (auxOpen = { ...auxOpen, [task]: !auxOpen[task] });
	const toggleAll = () =>
		(auxOpen = Object.fromEntries(auxTasks.map((task) => [task, !allOpen])) as Record<
			string,
			boolean
		>);
</script>

<!-- sub-agents -->
<section class="glass-item hr-card" data-section="delegation" data-jump="delegation">
	<header class="hr-card-head">
		<div class="hr-card-heading">
			<h3 class="hr-card-title">子代理</h3>
			<p class="hr-card-hint">Hermes 把子任务分出去时用它；兜底链独立，不沿用对话那条。</p>
		</div>
	</header>
	<div class="hr-fields">
		<div class="hr-field">
			<div class="hr-field-label">模型</div>
			<div class="hr-field-ctl">
				<ModelPicker
					label="子代理模型"
					value={draft.delegation.model}
					models={modelIds}
					emptyLabel="跟随主模型"
					on:change={(e) => setDelegation(e.detail)}
				/>
			</div>
		</div>
		<div class="hr-field">
			<div class="hr-field-label">失败时依次换<small>最多 {ROUTING_MAX_FALLBACKS} 个</small></div>
			<div class="hr-field-ctl">
				<ChainEditor
					label="子代理兜底链"
					chain={draft.delegation.fallback}
					models={modelIds}
					primary={delegationPrimary}
					limit={ROUTING_MAX_FALLBACKS}
					on:change={(e) => (draft.delegation.fallback = e.detail)}
				/>
			</div>
		</div>
	</div>
</section>

<!-- media -->
<section class="glass-item hr-card" data-section="media" data-jump="media">
	<header class="hr-card-head">
		<div class="hr-card-heading">
			<h3 class="hr-card-title">媒体识别</h3>
			<p class="hr-card-hint">
				语音、图片、视频先交给它处理，失败或模型不支持该模态时自动回退各入口原来的路。
			</p>
		</div>
	</header>
	<div class="hr-fields">
		<div class="hr-field">
			<div class="hr-field-label">模型</div>
			<div class="hr-field-ctl">
				<ModelPicker
					label="媒体识别模型"
					value={draft.media.model}
					models={mediaModelIds}
					emptyLabel="不走首选"
					extraOptions={[{ id: MEDIA_FOLLOW_MAIN, label: '跟随主模型', follow: true }]}
					on:change={(e) => (draft.media.model = e.detail)}
				/>
				{#if draft.media.model === MEDIA_FOLLOW_MAIN}
					<p class="hr-note" data-media-follow-hint>
						当前跟随 {modelLabel(draft.main)}；切主模型后自动切换。主模型原生支持看图时直接看原图，不支持语音或视频时自动回退。
					</p>
				{/if}
			</div>
		</div>
		<label class="hr-field">
			<span class="hr-field-label">超时</span>
			<span class="hr-field-ctl hr-inline">
				<input
					class="glass-input hr-num"
					type="number"
					min={MEDIA_TIMEOUT_MIN}
					max={MEDIA_TIMEOUT_MAX}
					step="10"
					aria-invalid={mediaTimeoutInvalid}
					bind:value={draft.media.timeout}
				/>
				<span class="hr-note">秒（{MEDIA_TIMEOUT_MIN}–{MEDIA_TIMEOUT_MAX}）</span>
				{#if mediaTimeoutInvalid}
					<span class="hr-lane-warn">请输入 {MEDIA_TIMEOUT_MIN}–{MEDIA_TIMEOUT_MAX} 之间的整数</span
					>
				{/if}
			</span>
		</label>
	</div>
</section>

<!-- AGY first -->
<section class="glass-item hr-card" data-section="agy">
	<header class="hr-card-head">
		<div class="hr-card-heading">
			<h3 class="hr-card-title">AGY 优先</h3>
			<p class="hr-card-hint">
				回答卡片和协作台的界面任务先用 Google 账号登录的 offiagy，不行再走网关 agy。
			</p>
		</div>
		{#if agyPrefs}
			<button
				type="button"
				class="hr-mini-btn hr-nowrap"
				disabled={agyRefreshing}
				title="立即从 offiagy models 重新拉取最新模型列表"
				on:click={refreshAgyModels}
			>
				{agyRefreshing ? '刷新中…' : '刷新模型'}
			</button>
		{/if}
	</header>
	{#if !agyPrefs || !agyDraft}
		{#if agyError}
			<div class="hr-inline hr-pad-top">
				<span class="hr-probe-error">读取失败：{agyError}</span>
				<button type="button" class="hr-mini-btn" on:click={() => loadAgy()}>重试</button>
			</div>
		{:else}
			<p class="hr-note hr-pad-top" role="status">读取中…（要列出 offiagy 的模型，第一次稍慢）</p>
		{/if}
	{:else}
		{#if !agyPrefs.teams.error}
			{#if agyModels.length}
				<p class="hr-readline">
					offiagy 模型 <b>{agyModels.length}</b> 个{agyModelsAt
						? ` · ${clockText(agyModelsAt)} 更新`
						: ''} · 每小时自动刷新
				</p>
			{:else if !agyModelsError}
				<p class="hr-readline">还没拉到 offiagy 的模型列表，可以点「刷新模型」重试。</p>
			{/if}
			{#if agyModelsError}
				<p class="hr-probe-error">{agyModelsError}</p>
			{/if}
		{/if}
		<div class="hr-fields">
			<div class="hr-field" data-agy="card" data-jump="agy-card">
				<div class="hr-field-label">
					回答卡片<small>HTML 卡片先用它，不行再走网关</small>
				</div>
				<div class="hr-field-ctl">
					<select
						class="glass-input hr-select"
						aria-label="回答卡片的 offiagy 模型"
						bind:value={agyDraft.card_model}
					>
						<option value="">关闭：直接走网关 agy</option>
						{#each modelOptions(agyModels, agyDraft.card_model) as m (m.id)}
							<option value={m.id}>{m.name === m.id ? m.id : `${m.name} · ${m.id}`}</option>
						{/each}
					</select>
					{#if !agyPrefs.card.signed_in}
						<p class="hr-note hr-note-warn">
							没有 Google 登录凭据，卡片不会尝试 offiagy，只走网关 agy。
						</p>
					{/if}
				</div>
			</div>
			{#if agyPrefs.teams.error}
				<p class="hr-probe-error hr-pad-top">协作台部分读取失败：{agyPrefs.teams.error}</p>
			{:else}
				<div class="hr-field" data-agy="ui" data-jump="agy-ui">
					<div class="hr-field-label">
						界面任务起点<small>没点名执行器的界面任务从这开始</small>
					</div>
					<div class="hr-field-ctl">
						<div class="hr-picker" role="radiogroup" aria-label="界面任务起点">
							{#each agyChoices as c (c.name)}
								<button
									type="button"
									class="halo-wb-opt hr-runner"
									role="radio"
									data-runner={c.name}
									title={c.note}
									aria-checked={agyDraft.ui_runner === c.name}
									on:click={() => {
										if (agyDraft) agyDraft.ui_runner = c.name;
									}}>{runnerLabel(c.name)}</button
								>
							{/each}
						</div>
						<p class="hr-note">依次尝试：{uiChain.map(runnerLabel).join(' › ')}</p>
					</div>
				</div>
				<div class="hr-field" data-agy="offiagy-model" data-jump="agy-offiagy">
					<div class="hr-field-label">
						offiagy 模型<small>协作台、/offiagy 跑 AGY 时用</small>
					</div>
					<div class="hr-field-ctl">
						<select
							class="glass-input hr-select"
							aria-label="offiagy 模型"
							bind:value={agyDraft.offiagy_model}
						>
							<option value="">AGY 默认（agy 自己的设置）</option>
							{#each modelOptions(agyModels, agyDraft.offiagy_model) as m (m.id)}
								<option value={m.id}>{m.name === m.id ? m.id : `${m.name} · ${m.id}`}</option>
							{/each}
						</select>
					</div>
				</div>
			{/if}
		</div>
	{/if}
</section>

<!-- auxiliary tasks: one line each, open to edit -->
<section class="glass-item hr-card" data-section="auxiliary">
	<header class="hr-card-head">
		<div class="hr-card-heading">
			<h3 class="hr-card-title">
				辅助任务
				<span class="hr-tag"
					>{auxCustomCount} 项单独指定 · {auxTasks.length - auxCustomCount} 项跟随</span
				>
				{#if auxChanged.size > 0}
					<span class="hr-tag hr-tag-warn">未保存 {auxChanged.size}</span>
				{/if}
			</h3>
			<p class="hr-card-hint">
				压缩上下文、起标题、提取网页这类小活儿；「跟随主模型」就用对话主模型和它的兜底链。
			</p>
		</div>
		{#if auxTasks.length}
			<button type="button" class="hr-mini-btn hr-nowrap" on:click={toggleAll}>
				{allOpen ? '全部收起' : '全部展开'}
			</button>
		{/if}
	</header>
	<div class="hr-aux">
		{#each auxTasks as task (task)}
			{@const row = draft.auxiliary[task]}
			{@const open = Boolean(auxOpen[task])}
			<div
				class="hr-aux-row"
				data-task={task}
				data-jump="aux:{task}"
				data-open={open ? '' : undefined}
				data-dirty={auxChanged.has(task) ? '' : undefined}
			>
				<button
					type="button"
					class="hr-aux-sum"
					aria-expanded={open}
					on:click={() => toggleAux(task)}
				>
					<span class="hr-aux-name">
						<span>{auxTaskLabel(task)}</span>
						{#if AUX_TASKS[task]?.hint}<span class="hr-aux-hint">{AUX_TASKS[task].hint}</span>{/if}
					</span>
					<span class="hr-aux-val" class:hr-aux-follow={!row.model}>
						<span
							class="hr-dot"
							class:hr-dot-follow={!row.model}
							data-family={modelFamily(row.model)}
							aria-hidden="true"
						></span>
						<span class="hr-aux-model">{modelLabel(row.model)}</span>
						{#if row.model && row.fallback.length}
							<span class="hr-aux-chain"
								>› {row.fallback.map((id) => modelLabel(id)).join(' › ')}</span
							>
						{/if}
					</span>
					<span class="hr-chev" aria-hidden="true"></span>
				</button>
				{#if open}
					<div class="hr-aux-edit">
						<ModelPicker
							compact
							label={auxTaskLabel(task)}
							value={row.model}
							models={modelIds}
							emptyLabel="跟随主模型"
							on:change={(e) => setAux(task, e.detail)}
						/>
						{#if row.model && !isForeignModel(row.model)}
							<div class="hr-aux-chainedit">
								<span class="hr-sub-label">兜底</span>
								<ChainEditor
									compact
									label="{auxTaskLabel(task)}兜底"
									chain={row.fallback}
									models={modelIds}
									primary={row.model}
									limit={ROUTING_MAX_AUX_FALLBACKS}
									on:change={(e) => (draft.auxiliary[task].fallback = e.detail)}
								/>
							</div>
						{/if}
					</div>
				{/if}
			</div>
		{/each}
	</div>
</section>
