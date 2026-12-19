<script lang="ts">
	import { onMount } from 'svelte';
	import { gatewayVersions, type VersionRow } from '$lib/apis/hermes';

	type Route = {
		route: string;
		provider: string;
		key_name: string;
		key_ref: string;
		source?: string;
		endpoint: string;
		target: string | null;
		override: string | null;
		version: number;
		priority: number;
		weight: number;
		manual: boolean;
		shared: string[];
		reason: string;
	};
	export let row: VersionRow;
	export let keyOnly = false;
	export let onPrioritySaved: (keyRef: string, priority: number) => void = () => {};
	export let onSaved: (keyRef: string, target: string, source?: string) => void = () => {};
	export let version: number;
	export let close: () => void;
	export let pending = false;

	let routes: Route[] = [];
	let selected: Route | null = null;
	let loading = '';
	let error = '';
	let feedback = '';
	let candidate = '';
	let priority: number | undefined;
	let priorityAsk = false;
	$: lowest = Math.min(...routes.map((item) => item.priority));
	$: validPriority =
		typeof priority === 'number' &&
		Number.isInteger(priority) &&
		priority >= -999 &&
		priority <= 999;
	$: changedPriority = !!selected && priority !== selected.priority;
	let confirm: 'switch' | 'inherit' | null = null;
	let models: string[] = [];
	let history: { version: number; at: string }[] = [];
	let panel: HTMLElement;

	async function run(label: string, fn: () => Promise<void>) {
		if (loading) return;
		pending = true;
		loading = label;
		error = feedback = '';
		confirm = null;
		priorityAsk = false;
		try {
			await fn();
		} catch (e) {
			error = e instanceof Error ? e.message : '读取失败，请刷新后重试';
		} finally {
			loading = '';
			pending = false;
		}
	}

	function request<T>(action: string, extra = {}) {
		return gatewayVersions<T>(localStorage.token, 'route_' + action, {
			alias: row.alias,
			version,
			route: selected?.route,
			route_version: selected?.version,
			...extra
		});
	}

	function choose(item: Route | null) {
		selected = item;
		priority = item?.priority;
		priorityAsk = false;
		candidate = item?.target ?? '';
		confirm = null;
		models = [];
		history = [];
		error = feedback = '';
	}

	function load() {
		void run('正在核对分组和供应商白名单', async () => {
			const data = await request<{ routes: Route[] }>('list');
			routes = data.routes;
			choose(null);
		});
	}

	onMount(() => {
		panel.scrollIntoView?.({ block: 'nearest' });
		load();
	});

	function savePriority() {
		const item = selected;
		if (!item || !validPriority || !changedPriority || !item.manual) return;
		void run('正在保存优先级并核对结果', async () => {
			const result = await request<{ key_ref: string; priority: number }>('priority', {
				expected_priority: item.priority,
				priority
			});
			const updated = { ...item, priority: result.priority };
			routes = routes
				.map((r) => (r.route === item.route ? updated : r))
				.sort((a, b) => a.priority - b.priority);
			selected = updated;
			priority = result.priority;
			onPrioritySaved(result.key_ref, result.priority);
			feedback = `${item.provider} · ${item.key_name} 优先级已更新，使用此密钥的入口已重新排序。`;
		});
	}

	function discover() {
		void run('正在读取该供应商的模型列表', async () => {
			models = (await request<{ models: string[] }>('models')).models;
			feedback = models.length
				? '可从下方选择型号，也可直接输入。'
				: '上游未列出同系列型号，可直接输入。';
		});
	}

	function revisions() {
		void run('正在读取线路历史', async () => {
			history = (await request<{ items: typeof history }>('history')).items;
			if (!history.length) feedback = '这条线路暂无历史版本';
		});
	}

	function pickRevision(revision: number) {
		void run('正在读取历史映射', async () => {
			const { target } = await request<{ target: string | null }>('history', { revision });
			if (!target) {
				feedback = keyOnly
					? '这条历史记录里没有该密钥的映射。'
					: row.target
						? '这条历史记录未单独指定型号，可选择跟随分组。'
						: '这条历史记录没有此自动入口。';
				return;
			}
			candidate = target;
			feedback = '已填入历史型号，请核对当前匹配范围后保存。';
		});
	}

	function submit(action: 'test' | 'switch' | 'inherit') {
		const item = selected;
		if (!item) return;
		const target = action === 'inherit' ? row.target : candidate.trim();
		const label = row.image
			? action === 'test'
				? '正在核对生图目录'
				: '正在核对目录并保存'
			: action === 'test'
				? '正在测试指定线路'
				: '正在复测并保存这条线路';
		void run(label, async () => {
			if (action === 'test') {
				const { ms, catalog } = await request<{ ms?: number; catalog?: boolean }>('test', {
					target
				});
				if (catalog) {
					feedback = `上游目录包含 ${target}，未发起绘图。`;
					return;
				}
				feedback = `${item.provider} · ${item.key_name} · ${target} 测试通过，耗时 ${ms} 毫秒`;
				return;
			}
			const saved = await request<Route>(action, { target });
			routes = routes.map((r) => (r.route === saved.route ? saved : r));
			choose(saved);
			if (keyOnly && saved.target) onSaved(saved.key_ref, saved.target, saved.source);
			feedback = `${saved.provider} · ${saved.key_name} 已${saved.override ? '单独指定' : '跟随分组'} · ${saved.target}`;
		});
	}
</script>

<section class="suppliers" bind:this={panel} aria-label="供应商密钥">
	<div class="line">
		<strong>{row.alias} · 供应商密钥</strong>
		<div class="buttons">
			<button class="hr-mini-btn" type="button" disabled={pending} on:click={load}>重新读取</button>
			<button class="hr-mini-btn" type="button" disabled={pending} on:click={close}>收起</button>
		</div>
	</div>
	<p>
		{keyOnly
			? '选择线路后可调整密钥优先级或单独修改当前模型的重定向。'
			: row.target
				? '分组默认 · ' + row.target + '。单独指定的线路不会随分组切换。'
				: '自动入口按线路独立配置，只能在该线路原有的模型系列内调整。'}
	</p>
	{#if routes.length}
		<div class="lines">
			{#each routes as item, i (item.route)}
				<button
					type="button"
					class="supplier"
					aria-pressed={selected?.route === item.route}
					disabled={pending}
					on:click={() => choose(item)}
				>
					<span class="line"
						><strong>{item.provider}</strong><small
							>{item.reason
								? '只读'
								: keyOnly
									? '密钥映射'
									: item.override
										? '单独指定'
										: '跟随分组'}</small
						></span
					>
					{#if item.manual}
						<small class="rank">优先级 {item.priority} · 权重 {item.weight}</small>
					{/if}
					<span class="model">{item.target || '自定义规则'}</span>
					<small>{item.key_name} · {item.endpoint} · 线路 {i + 1}</small>
				</button>
			{/each}
		</div>
	{:else if !loading && !error}
		<p>没有已启用且匹配此别名的供应商，请检查网关的分组、模型白名单和端点。</p>
	{/if}
	{#if selected}
		{#if selected.reason}
			<p>{selected.reason}</p>
		{:else}
			<div class="editor">
				<strong>{selected.provider} · {selected.key_name} · {row.alias} → {selected.target}</strong>
				{#if selected.manual}
					<section class="priority-editor" aria-label="密钥优先级">
						<div class="buttons">
							<label
								>优先级
								<input
									class="glass-input hr-select"
									type="number"
									aria-label="优先级"
									min="-999"
									max="999"
									step="1"
									bind:value={priority}
									disabled={pending}
									on:input={() => {
										priorityAsk = false;
										confirm = null;
										feedback = '';
									}}
								/>
							</label>
							<button
								class="hr-mini-btn"
								type="button"
								disabled={pending ||
									lowest <= -999 ||
									(selected.priority === lowest &&
										routes.filter((r) => r.priority === lowest).length === 1)}
								on:click={() => {
									priority = lowest - 1;
									priorityAsk = false;
									confirm = null;
								}}>设为首选</button
							>
							{#if !priorityAsk}
								<button
									type="button"
									class="hr-mini-btn hr-primary"
									disabled={pending || !changedPriority || !validPriority}
									on:click={() => {
										priorityAsk = true;
										confirm = null;
									}}>保存优先级</button
								>
							{/if}
						</div>
						<small>数字小的先尝试，同级按权重分配。范围 −999 到 999。</small>
						{#if selected.shared?.length}
							<p class="warn">共用这把密钥的 {selected.shared.join('、')} 也会调整优先级。</p>
						{/if}
						{#if !validPriority}<p class="warn">请输入范围内的整数。</p>{/if}
						{#if priorityAsk}
							<p>
								确认将 {selected.provider} 的「{selected.key_name}」从 {selected.priority} 调到 {priority}？上游型号不变。
							</p>
							<div class="buttons">
								<button class="hr-mini-btn hr-primary" type="button" on:click={savePriority}
									>确认调整优先级</button
								>
								<button
									class="hr-mini-btn"
									type="button"
									on:click={() => {
										priority = selected?.priority;
										priorityAsk = false;
									}}>取消</button
								>
							</div>
						{:else if changedPriority}
							<button
								class="hr-mini-btn"
								type="button"
								disabled={pending}
								on:click={() => (priority = selected?.priority)}>还原优先级</button
							>
						{/if}
					</section>
				{/if}
				{#if selected.source?.endsWith('*')}
					<p class="warn">此密钥使用前缀规则 {selected.source}。保存会改变所有匹配该前缀的请求。</p>
				{/if}
				<label
					>该密钥的上游型号
					<input
						class="glass-input hr-select"
						bind:value={candidate}
						maxlength="127"
						disabled={pending}
						on:input={() => {
							confirm = null;
							feedback = '';
						}}
					/>
				</label>
				<div class="buttons">
					<button class="hr-mini-btn" type="button" disabled={pending} on:click={discover}
						>读取供应商型号</button
					>
					<button class="hr-mini-btn" type="button" disabled={pending} on:click={revisions}
						>线路历史</button
					>
				</div>
				{#if models.length}
					<select
						class="glass-input hr-select"
						aria-label="供应商可选型号"
						disabled={pending}
						value={candidate}
						on:change={(event) => {
							candidate = event.currentTarget.value;
							confirm = null;
							feedback = '';
						}}
					>
						<option value="" disabled>选择候选型号</option>
						{#each models as model}<option value={model}>{model}</option>{/each}
					</select>
				{/if}
				{#if history.length}
					<div class="buttons">
						{#each history as item}
							<button
								class="hr-mini-btn"
								type="button"
								disabled={pending}
								on:click={() => pickRevision(item.version)}
								>#{item.version} · {new Date(item.at).toLocaleString()}</button
							>
						{/each}
					</div>
				{/if}
				<p>
					{row.image
						? '生图只核对所选密钥的上游目录，不自动绘图。'
						: '测试使用所选线路，可能产生费用。保存前会复测，失败时保留原映射。'}
				</p>
				{#if confirm}
					<p class="warn">
						确认将 {selected.provider} 下「{selected.key_name}」的 {selected.source ?? row.alias}
						{confirm === 'inherit'
							? '恢复为分组默认 ' + row.target
							: '指定为 ' + candidate.trim()}？
					</p>
					<div class="buttons">
						<button
							type="button"
							class="hr-mini-btn hr-primary"
							on:click={() => confirm && submit(confirm)}
							>{row.image ? '确认并校验' : '确认并复测'}</button
						>
						<button class="hr-mini-btn" type="button" on:click={() => (confirm = null)}>取消</button
						>
					</div>
				{:else}
					<div class="buttons">
						<button
							class="hr-mini-btn"
							type="button"
							disabled={pending || !candidate.trim()}
							on:click={() => submit('test')}>{row.image ? '校验目录' : '测试此线路'}</button
						>
						<button
							type="button"
							class="hr-mini-btn hr-primary"
							disabled={pending ||
								changedPriority ||
								!candidate.trim() ||
								selected.override === candidate.trim()}
							on:click={() => (confirm = 'switch')}>单独指定型号</button
						>
						{#if selected.override && row.target}<button
								class="hr-mini-btn"
								type="button"
								disabled={pending}
								on:click={() => (confirm = 'inherit')}>恢复跟随分组</button
							>{/if}
					</div>
				{/if}
			</div>
		{/if}
	{/if}
	{#if loading || feedback}<p role="status">{loading || feedback}</p>{/if}
	{#if error}<p role="alert" class="warn">{error}</p>{/if}
</section>

<style>
	.suppliers,
	.editor,
	.lines {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 0.65rem;
	}
	.suppliers {
		margin-top: 1rem;
		border-top: 1px solid var(--hr-line);
		padding-top: 0.9rem;
	}
	.line,
	.buttons {
		display: flex;
		gap: 0.5rem;
		align-items: center;
		flex-wrap: wrap;
	}
	.line {
		justify-content: space-between;
	}
	input,
	select {
		display: block;
		width: 100%;
		margin-top: 0.25rem;
	}
	.supplier:disabled {
		opacity: 0.55;
	}
	.supplier,
	.editor {
		border: 1px solid var(--hr-line-2);
		border-radius: 0.8rem;
		padding: 0.8rem;
	}
	.rank {
		display: block;
		margin-top: 0.35rem;
	}
	.priority-editor {
		display: grid;
		gap: 0.6rem;
		padding: 0.75rem;
		background: rgb(100 116 139 / 0.06);
		border-radius: 0.7rem;
	}
	.priority-editor .buttons {
		align-items: end;
	}
	.priority-editor input {
		width: 7rem;
	}
	.supplier {
		min-width: 0;
		text-align: left;
		background: transparent;
	}
	.supplier[aria-pressed='true'] {
		background: rgb(var(--halo-cyan-deep-rgb) / 0.08);
		border-color: var(--scifi-cyan, rgb(var(--halo-cyan-deep-rgb)));
	}
	.model {
		display: block;
		margin: 0.45rem 0;
	}
	small {
		font-size: 0.75rem;
		opacity: 0.8;
	}
	.warn {
		color: var(--hr-amber);
	}
	@container (min-width:600px) {
		.lines {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
	}
	@container (min-width:900px) {
		.lines {
			grid-template-columns: repeat(3, minmax(0, 1fr));
		}
	}
	@container (min-width:1200px) {
		.lines {
			grid-template-columns: repeat(4, minmax(0, 1fr));
		}
	}
</style>
