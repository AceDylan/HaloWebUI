<script lang="ts">
	import {
		gatewayVersions,
		type ModelVersionOption,
		type VersionRow,
		type VersionSnapshot
	} from '$lib/apis/hermes';

	import ProviderVersions from './ProviderVersions.svelte';

	let supplier: VersionRow | null = null;
	let pending = false;
	let snap: VersionSnapshot | undefined;
	let busy = '';
	let selected = '';
	let candidate = '';
	let options: ModelVersionOption[] = [];
	let error = '';
	let notice = '';
	let confirmed = false;
	let revision = 0;
	$: info = options.find((item) => item.name === candidate);
	$: current = snap?.rows.find((row) => row.alias === selected)?.target;
	$: baseline = options.find((item) => item.name === current);

	async function run(label: string, fn: () => Promise<void>) {
		if (busy) return;
		busy = label;
		error = notice = '';
		confirmed = false;
		try {
			await fn();
		} catch (e) {
			error = e instanceof Error ? e.message : '请求失败，请稍后重试';
		} finally {
			busy = '';
		}
	}

	async function refresh() {
		const next = await gatewayVersions<VersionSnapshot>(localStorage.token, 'list');
		snap = next;
		supplier = null;
		selected = '';
	}

	function updateTarget(keyRef: string, target: string) {
		if (!snap || !supplier) return;
		const updated = {
			...supplier,
			providers: supplier.providers?.map((item) =>
				item.key_ref === keyRef ? { ...item, target } : item
			)
		};
		snap.rows = snap.rows.map((row) => (row.alias === updated.alias ? updated : row));
		supplier = updated;
	}

	function edit(row: VersionRow) {
		supplier = null;
		selected = row.alias;
		candidate = row.target ?? '';
		revision = 0;
		options = [];
		void run('正在读取模型目录', async () => {
			options = (
				await gatewayVersions<{ options: ModelVersionOption[] }>(localStorage.token, 'options', {
					alias: selected
				})
			).options;
		});
	}

	function previous() {
		if (!revision) {
			candidate = current ?? '';
			confirmed = false;
			return;
		}
		void run('正在读取历史版本', async () => {
			const result = await gatewayVersions<{ target: string | null }>(
				localStorage.token,
				'history',
				{
					alias: selected,
					revision
				}
			);
			if (!result.target) throw new Error('该记录中没有这个别名');
			candidate = result.target;
		});
	}

	function submit(apply: boolean) {
		const fields = { alias: selected, target: candidate.trim(), version: snap?.version };
		void run(apply ? '正在复测并切换' : '正在测试候选模型', async () => {
			const result = await gatewayVersions<{ ms?: number; target?: string }>(
				localStorage.token,
				apply ? 'switch' : 'test',
				fields
			);
			if (apply) {
				notice = `${selected} 已切换到 ${result.target}`;
				await refresh();
			} else {
				notice = `${candidate} 已返回正文 · ${result.ms} 毫秒`;
			}
		});
	}
</script>

<section class="glass-item hr-card versions" aria-label="网关模型版本">
	<header class="hr-card-head">
		<div class="hr-card-heading">
			<h3 class="hr-card-title">网关模型版本</h3>
			<p class="hr-card-hint">
				{#if snap?.key_only}
					每把密钥单独设置。修改上游型号不会影响同一供应商的其他密钥。
				{:else}
					查看各供应商的上游型号和近期回报。
				{/if}
				近期回报取自最近 100 次请求，独立登录的 Codex 不受影响。
			</p>
		</div>
		<button
			type="button"
			disabled={!!busy || pending}
			on:click={() => run('正在读取版本', refresh)}
		>
			{snap ? '刷新' : '查看版本'}
		</button>
	</header>
	{#if snap}
		<div class="cards">
			{#each snap.rows as row (row.alias)}
				<div class="route" class:chosen={selected === row.alias || supplier?.alias === row.alias}>
					<div class="line">
						<strong>{row.alias}</strong>
						{#if row.target}
							<button type="button" disabled={!!busy || pending} on:click={() => edit(row)}
								>分组默认</button
							>
						{/if}
					</div>
					{#if snap.key_only}
						<dl>
							{#each row.providers ?? [] as provider}
								<div class="mapping">
									<dt>{provider.name}<small>{provider.key_name}</small></dt>
									<dd>{provider.target}</dd>
								</div>
							{:else}
								<small>未读取到此别名的密钥重定向</small>
							{/each}
						</dl>
					{:else}
						<div>
							{row.target ??
								(row.alias === 'auto-free' ? '免费渠道 · DeepSeek 优先' : '自动选择 · 多系列')}
						</div>
					{/if}
					<small>近期回报 · {row.seen.join('、') || '暂无记录'}</small>
					{#if row.image}
						<small>生图请在 CCHP 的「密钥 → 模型列表 → 模型重定向」修改。</small>
					{:else}
						<button
							class="route-select"
							type="button"
							disabled={!!busy || pending}
							on:click={() => {
								selected = '';
								error = notice = '';
								supplier = row;
							}}>按密钥管理</button
						>
					{/if}
				</div>
			{/each}
		</div>
		{#if supplier}
			{#key supplier.alias}
				<ProviderVersions
					keyOnly={snap.key_only ?? false}
					onSaved={updateTarget}
					row={supplier}
					version={snap.version}
					bind:pending
					close={() => (supplier = null)}
				/>
			{/key}
		{:else if selected}
			<div class="edit">
				<div class="line">
					<strong>{selected} · 当前 {current}</strong>
					<button
						type="button"
						disabled={!!busy || pending}
						on:click={() => {
							selected = '';
							error = notice = '';
						}}>收起</button
					>
				</div>
				<div class="fields">
					<label
						>同系列候选型号
						<input
							bind:value={candidate}
							list="gateway-candidates"
							maxlength="127"
							disabled={!!busy || pending}
							on:input={() => {
								confirmed = false;
								notice = '';
								revision = 0;
							}}
						/>
						<datalist id="gateway-candidates">
							{#each options as option}<option value={option.name}></option>{/each}
						</datalist>
					</label>
					<label
						>从历史记录选择版本
						<select bind:value={revision} disabled={!!busy || pending} on:change={previous}>
							<option value={0}>当前版本</option>
							{#each snap.history as entry}
								<option value={entry.version}
									>#{entry.version} · {new Date(entry.at).toLocaleString()}</option
								>
							{/each}
						</select>
					</label>
				</div>
				{#if info}
					<small
						class:warn={baseline &&
							((baseline.tools && !info.tools) ||
								(baseline.vision && !info.vision) ||
								(baseline.context ?? 0) > (info.context ?? 0))}
					>
						目录能力 · 上下文 {info.context?.toLocaleString() ?? '未知'} · 工具 {info.tools
							? '支持'
							: '未标明'} · 图片 {info.vision ? '支持' : '未标明'}
					</small>
				{:else}
					<small>没有候选能力资料，请核对上下文、工具和图片支持。</small>
				{/if}
				<p>
					测试会发出一条真实请求，可能计费。切换前会复测，仅更新本分组的这个别名，Hermes
					的上下文等参数保持不变。
				</p>
				{#if confirmed}
					<p class="warn">
						确认将 {selected} 从 {current} 切换到 {candidate}？仅跟随分组的供应商生效，单独指定的线路保持原样。
					</p>
				{/if}
				<div class="actions">
					<button
						type="button"
						disabled={!!busy || !candidate.trim()}
						on:click={() => submit(false)}>测试</button
					>
					<button
						class="primary"
						type="button"
						disabled={!!busy || !candidate.trim() || candidate.trim() === current}
						on:click={() => (confirmed ? submit(true) : (confirmed = true))}
					>
						{confirmed ? '确认并复测' : revision ? '回退到此版本' : '切换版本'}
					</button>
					{#if confirmed}<button type="button" on:click={() => (confirmed = false)}>取消</button
						>{/if}
				</div>
			</div>
		{/if}
	{/if}
	{#if busy || notice}<p role="status">{busy || notice}</p>{/if}
	{#if error}<p class="warn" role="alert">{error}</p>{/if}
</section>

<style>
	.versions {
		container-type: inline-size;
		font-size: 0.8125rem;
		overflow-wrap: anywhere;
	}
	.cards,
	.fields,
	.edit {
		display: grid;
		gap: 0.625rem;
		grid-template-columns: minmax(0, 1fr);
	}
	.cards,
	.edit,
	p[role] {
		margin-top: 0.75rem;
	}
	.route,
	.edit {
		padding: 0.75rem;
		border: 1px solid rgb(128 128 128 / 22%);
		border-radius: 0.9rem;
	}
	.mapping {
		display: grid;
		grid-template-columns: minmax(0, 2fr) minmax(0, 3fr);
		align-items: baseline;
		gap: 0.5rem;
		padding: 0.35rem 0;
		border-top: 1px solid rgb(128 128 128 / 15%);
	}
	.mapping dd {
		text-align: right;
		font-size: 0.75rem;
	}
	.route-select {
		margin-top: 0.5rem;
		width: 100%;
	}
	.chosen {
		border-color: #14b8a6;
	}
	.line,
	.actions {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 0.5rem;
	}
	.line {
		justify-content: space-between;
		min-height: 2.5rem;
	}
	label {
		min-width: 0;
	}
	button,
	input,
	select {
		border-radius: 0.65rem;
		padding: 0.5rem 0.75rem;
		background: rgb(128 128 128 / 10%);
		min-height: 2.5rem;
	}
	button {
		flex-shrink: 0;
	}
	input,
	select {
		display: block;
		width: 100%;
		margin-top: 0.25rem;
	}
	.primary {
		background: #0f766e;
		color: white;
	}
	button:disabled {
		opacity: 0.55;
	}
	small {
		display: block;
		font-size: 0.75rem;
		opacity: 0.8;
		margin-top: 0.25rem;
	}
	.warn {
		color: #b45309;
	}
	:global(.dark) .warn {
		color: #fbbf24;
	}
	@container (min-width: 600px) {
		.cards,
		.fields {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
	}
	@container (min-width: 900px) {
		.cards {
			grid-template-columns: repeat(3, minmax(0, 1fr));
		}
	}
	@container (min-width: 1200px) {
		.cards {
			grid-template-columns: repeat(4, minmax(0, 1fr));
		}
	}
</style>
