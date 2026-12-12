<script lang="ts">
	import { onMount } from 'svelte';
	import { gatewayVersions, type VersionRow } from '$lib/apis/hermes';

	type Route = {
		route: string;
		provider: string;
		key_name: string;
		key_ref: string;
		endpoint: string;
		target: string | null;
		override: string | null;
		version: number;
		reason: string;
	};
	export let row: VersionRow;
	export let keyOnly = false;
	export let onSaved: (keyRef: string, target: string) => void = () => {};
	export let version: number;
	export let close: () => void;
	export let pending = false;

	let routes: Route[] = [];
	let selected: Route | null = null;
	let loading = '';
	let error = '';
	let feedback = '';
	let candidate = '';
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
			feedback = '已填入历史型号。保存只影响这条线路的当前别名。';
		});
	}

	function submit(action: 'test' | 'switch' | 'inherit') {
		const item = selected;
		if (!item) return;
		const target = action === 'inherit' ? row.target : candidate.trim();
		void run(action === 'test' ? '正在测试指定线路' : '正在复测并保存这条线路', async () => {
			if (action === 'test') {
				const { ms } = await request<{ ms: number }>('test', { target });
				feedback = `${item.provider} · ${item.key_name} · ${target} 测试通过，耗时 ${ms} 毫秒`;
				return;
			}
			const saved = await request<Route>(action, { target });
			routes = routes.map((r) => (r.route === saved.route ? saved : r));
			choose(saved);
			if (keyOnly && saved.target) onSaved(saved.key_ref, saved.target);
			feedback = `${saved.provider} · ${saved.key_name} 已${saved.override ? '单独指定' : '跟随分组'} · ${saved.target}`;
		});
	}
</script>

<section class="suppliers" bind:this={panel} aria-label="供应商密钥">
	<div class="line">
		<strong>{row.alias} · 供应商密钥</strong>
		<div class="buttons">
			<button type="button" disabled={pending} on:click={load}>重新读取</button>
			<button type="button" disabled={pending} on:click={close}>收起</button>
		</div>
	</div>
	<p>
		{keyOnly
			? '选择一把密钥。保存后可在 CCHP 该密钥的「模型列表 → 模型重定向」查看。'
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
					<span class="model">{item.target || '自定义规则'}</span>
					<small>{item.key_name} · {item.endpoint} · 线路 {i + 1}</small>
				</button>
			{/each}
		</div>
	{:else if !loading && !error}
		<p>没有已启用且匹配此别名的供应商，请检查 CCHP 的分组、白名单和端点。</p>
	{/if}
	{#if selected}
		{#if selected.reason}
			<p>{selected.reason}</p>
		{:else}
			<div class="editor">
				<strong>{selected.provider} · {selected.key_name} · {row.alias} → {selected.target}</strong>
				<label
					>该密钥的上游型号
					<input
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
					<button type="button" disabled={pending} on:click={discover}>读取供应商型号</button>
					<button type="button" disabled={pending} on:click={revisions}>线路历史</button>
				</div>
				{#if models.length}
					<select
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
							<button type="button" disabled={pending} on:click={() => pickRevision(item.version)}
								>#{item.version} · {new Date(item.at).toLocaleString()}</button
							>
						{/each}
					</div>
				{/if}
				<p>测试使用所选线路，可能产生费用。保存前会复测，失败时保留原映射。</p>
				{#if confirm}
					<p class="warn">
						确认只将 {selected.provider} 下「{selected.key_name}」的 {row.alias}
						{confirm === 'inherit'
							? '恢复为分组默认 ' + row.target
							: '指定为 ' + candidate.trim()}？
					</p>
					<div class="buttons">
						<button type="button" class="primary" on:click={() => confirm && submit(confirm)}
							>确认并复测</button
						>
						<button type="button" on:click={() => (confirm = null)}>取消</button>
					</div>
				{:else}
					<div class="buttons">
						<button
							type="button"
							disabled={pending || !candidate.trim()}
							on:click={() => submit('test')}>测试此线路</button
						>
						<button
							type="button"
							class="primary"
							disabled={pending || !candidate.trim() || selected.override === candidate.trim()}
							on:click={() => (confirm = 'switch')}>单独指定型号</button
						>
						{#if selected.override && row.target}<button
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
		border-top: 1px solid rgb(128 128 128 / 24%);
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
	button,
	input,
	select {
		min-width: 0;
		max-width: 100%;
		min-height: 2.6rem;
		background: rgb(128 128 128 / 10%);
		border-radius: 0.65rem;
		padding: 0.5rem 0.7rem;
	}
	input,
	select {
		display: block;
		width: 100%;
		margin-top: 0.25rem;
	}
	button:disabled {
		opacity: 0.55;
	}
	.supplier,
	.editor {
		border: 1px solid rgb(128 128 128 / 24%);
		border-radius: 0.8rem;
		padding: 0.8rem;
	}
	.supplier {
		text-align: left;
		background: transparent;
	}
	.supplier[aria-pressed='true'] {
		background: rgb(20 184 166 / 10%);
		border-color: #0d9488;
	}
	.model {
		display: block;
		margin: 0.45rem 0;
	}
	small {
		font-size: 0.75rem;
		opacity: 0.8;
	}
	.primary {
		background: #0f766e;
		color: white;
	}
	.warn {
		color: #b45309;
	}
	:global(.dark) .warn {
		color: #fbbf24;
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
