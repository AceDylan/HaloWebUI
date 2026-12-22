<script lang="ts">
	// 「Runner」: the default model and thinking effort of each background runner. Everything that can
	// be picked comes with the rows (Hermes asks the CLIs and relays), so a model released tomorrow
	// shows up after 刷新列表. The drafts belong to HermesRouting.svelte (`bind:drafts`).
	import type { HermesRunnerRow } from '$lib/apis/hermes';
	import { effortLabel } from '$lib/utils/hermes-routing';
	import {
		RUNNER_SEARCH_LIMIT,
		effortRequired,
		modelText,
		runnerEfforts,
		runnerValueText,
		searchModels,
		withModel,
		type RunnerDraft,
		type RunnerDrafts
	} from '$lib/utils/runner-settings';

	export let rows: HermesRunnerRow[] | null = null;
	export let drafts: RunnerDrafts = {};
	export let error = '';
	export let refreshing = false;
	export let disabled = false;
	/** runners with an unsaved change */
	export let changed: Set<string> = new Set();
	export let load: () => void;
	export let refresh: () => void;

	// the search of a long model list, per runner (undefined = closed)
	let queries: Record<string, string | undefined> = {};

	const set = (name: string, next: RunnerDraft) => (drafts = { ...drafts, [name]: next });
	const pickModel = (row: HermesRunnerRow, model: string) => {
		set(row.name, withModel(row, drafts[row.name], model));
		queries = { ...queries, [row.name]: undefined };
	};

	/** reclaude shows officlaude's (unsaved) choice while it follows it */
	const shownFor = (row: HermesRunnerRow, all: RunnerDrafts): RunnerDraft =>
		row.follow !== undefined && all[row.name].follow && all.officlaude
			? { ...all.officlaude, follow: true }
			: all[row.name];
	/** the models of the select: the usual ones, and whatever is picked now */
	const optionsFor = (row: HermesRunnerRow, model: string) =>
		row.models.filter((m) => m.common || m.id === model);
	const effortsFor = (row: HermesRunnerRow, draft: RunnerDraft) => {
		const list = runnerEfforts(row, draft.model);
		const known = draft.effort && !list.includes(draft.effort) ? [...list, draft.effort] : list;
		return effortRequired(row, draft.model) || !known.length ? known : ['', ...known];
	};
	const defaultEffort = (row: HermesRunnerRow, model: string) => {
		const own = row.models.find((m) => m.id === model)?.default_effort;
		return own ? `默认（${effortLabel(own)}）` : '默认';
	};
</script>

<section class="glass-item hr-card" data-section="runners">
	<header class="hr-card-head">
		<div class="hr-card-heading">
			<h3 class="hr-card-title">Runner 默认模型</h3>
			<p class="hr-card-hint">
				直接改各 runner 自己的配置，终端、Telegram、QQ
				和协作台用的是同一份；保存后下一次启动起生效。单次指定的模型和强度仍然优先。
			</p>
		</div>
		{#if rows}
			<button
				type="button"
				class="hr-mini-btn hr-nowrap"
				disabled={refreshing || disabled}
				title="重新向各 runner 和中转读取可选的模型与思考强度"
				on:click={refresh}>{refreshing ? '刷新中…' : '刷新列表'}</button
			>
		{/if}
	</header>
	{#if !rows}
		{#if error}
			<div class="hr-inline hr-pad-top">
				<span class="hr-probe-error">读取失败：{error}</span>
				<button type="button" class="hr-mini-btn" on:click={load}>重试</button>
			</div>
		{:else}
			<p class="hr-note hr-pad-top" role="status">正在向各 runner 读取可选模型…</p>
		{/if}
	{:else if error}
		<p class="hr-probe-error hr-pad-top">{error}</p>
	{/if}
</section>

{#if rows}
	<div class="rs-grid">
		{#each rows as row (row.name)}
			{@const draft = drafts[row.name]}
			{@const shown = shownFor(row, drafts)}
			{@const locked = disabled || !row.editable}
			{@const query = queries[row.name]}
			{@const efforts = effortsFor(row, draft)}
			{@const more = row.models.length - row.models.filter((m) => m.common).length}
			<section
				class="glass-item hr-card rs-card"
				data-runner-row={row.name}
				data-jump="runner-{row.name}"
				data-dirty={changed.has(row.name) ? '' : undefined}
			>
				<h3 class="hr-card-title">
					{row.name}
					<span class="hr-tag">{row.engine}</span>
					{#if changed.has(row.name)}<span class="hr-tag hr-tag-warn">未保存</span>{/if}
				</h3>
				<p class="hr-card-hint">用于 {row.scope}</p>

				{#if row.follow !== undefined}
					<div class="hr-picker rs-block" role="radiogroup" aria-label="{row.name} 设置来源">
						<button
							type="button"
							class="halo-wb-opt hr-effort-pill"
							role="radio"
							data-follow="yes"
							aria-checked={Boolean(draft.follow)}
							disabled={locked}
							on:click={() => set(row.name, { ...draft, follow: true })}>跟随 officlaude</button
						>
						<button
							type="button"
							class="halo-wb-opt hr-effort-pill"
							role="radio"
							data-follow="no"
							aria-checked={!draft.follow}
							disabled={locked}
							on:click={() => set(row.name, { ...shown, follow: false })}>单独设置</button
						>
					</div>
				{/if}

				{#if draft.follow}
					<p class="hr-note rs-block" data-runner-follows>
						现在是 {runnerValueText(row, { ...shown, follow: false })}，改 officlaude 时一起变。
					</p>
				{:else if !row.editable}
					<p class="hr-note rs-block">{row.reason}</p>
				{:else}
					<div class="rs-block">
						<span class="hr-sub-label">模型</span>
						<select
							class="glass-input hr-select rs-select"
							aria-label="{row.name} 模型"
							value={draft.model}
							disabled={locked}
							on:change={(e) => pickModel(row, e.currentTarget.value)}
						>
							{#if row.default_model !== null || !draft.model}
								<option value="">{row.default_model ?? '未设置'}</option>
							{/if}
							{#each optionsFor(row, draft.model) as m (m.id)}
								<option value={m.id}>{modelText(m)}</option>
							{/each}
						</select>
						{#if more > 0}
							{#if query === undefined}
								<button
									type="button"
									class="hr-mini-btn rs-more"
									disabled={locked}
									on:click={() => (queries = { ...queries, [row.name]: '' })}
									>从全部 {row.models.length} 个里搜</button
								>
							{:else}
								{@const found = searchModels(row.models, query)}
								<!-- svelte-ignore a11y-autofocus -->
								<input
									class="glass-input hr-select rs-select"
									type="search"
									autofocus
									aria-label="搜索 {row.name} 的模型"
									placeholder="输入模型名的一部分，如 opus 5"
									value={query}
									on:input={(e) => (queries = { ...queries, [row.name]: e.currentTarget.value })}
								/>
								{#if found.length}
									<div class="hr-picker rs-found" data-runner-found>
										{#each found.slice(0, RUNNER_SEARCH_LIMIT) as m (m.id)}
											<button
												type="button"
												class="halo-wb-opt hr-runner"
												data-model={m.id}
												on:click={() => pickModel(row, m.id)}>{m.id}</button
											>
										{/each}
									</div>
									{#if found.length > RUNNER_SEARCH_LIMIT}
										<p class="hr-note">
											共 {found.length} 个，只列出前 {RUNNER_SEARCH_LIMIT} 个，再多输几个字。
										</p>
									{/if}
								{:else if query.trim()}
									<p class="hr-note">没有匹配的模型。</p>
								{/if}
							{/if}
						{/if}
						{#if draft.long_context !== undefined}
							<label class="hr-inline rs-check">
								<input
									type="checkbox"
									checked={draft.long_context}
									disabled={locked}
									on:change={(e) =>
										set(row.name, { ...draft, long_context: e.currentTarget.checked })}
								/>
								<span class="hr-note">按 1M 上下文使用（模型名后加 [1m]）</span>
							</label>
						{/if}
					</div>
					{#if efforts.length}
						<div class="rs-block">
							<span class="hr-sub-label">思考强度</span>
							<div class="hr-picker" role="radiogroup" aria-label="{row.name} 思考强度">
								{#each efforts as effort (effort)}
									<button
										type="button"
										class="halo-wb-opt hr-effort-pill"
										role="radio"
										data-effort={effort || 'default'}
										title={effort || '不指定，用模型自己的默认强度'}
										aria-checked={draft.effort === effort}
										disabled={locked}
										on:click={() => set(row.name, { ...draft, effort })}
										>{effort ? effortLabel(effort) : defaultEffort(row, draft.model)}</button
									>
								{/each}
							</div>
							{#if row.engine === 'Claude Code'}
								<p class="hr-note">
									最高档 max 只能单次用 --effort max 指定，Claude Code 不会把它存成默认。
								</p>
							{/if}
						</div>
					{:else if draft.model}
						<p class="hr-note rs-block">这个模型没有思考强度可选。</p>
					{/if}
				{/if}
				{#if row.error}
					<p class="hr-probe-error rs-block">{row.error}</p>
				{/if}
			</section>
		{/each}
	</div>
{/if}

<style>
	/* two cards side by side from an unfolded phone up, one on a phone */
	.rs-grid {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(min(100%, 20rem), 1fr));
		gap: 0.75rem;
	}
	.rs-card {
		min-width: 0;
	}
	.rs-block {
		display: grid;
		justify-items: start;
		gap: 0.4rem;
		margin-top: 0.7rem;
	}
	.hr-picker.rs-block {
		display: flex;
	}
	.rs-select {
		width: 100%;
	}
	.rs-found {
		max-height: 14rem;
		overflow-y: auto;
	}
	.rs-check {
		cursor: pointer;
	}
</style>
