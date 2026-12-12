<script lang="ts">
	import GatewayVersions from './GatewayVersions.svelte';
	// 「模型库」: the models hermes can route to (its gateway models and the logged-in accounts'
	// models), each with a real one-request probe, and the history of saved routing changes with
	// a confirmed rollback. Probes and the draft belong to HermesRouting.svelte.
	import type {
		HermesAuthProvider,
		HermesModelSyncResult,
		HermesModelSyncState,
		HermesRoutingHistoryEntry,
		HermesRoutingModel
	} from '$lib/apis/hermes';
	import {
		API_MODE_LABELS,
		describeChange,
		historySourceLabel,
		modelFamily,
		modelLabel
	} from '$lib/utils/hermes-routing';

	type ProbeState = { state: 'run' | 'ok' | 'fail'; ms?: number; reply?: string; error?: string };

	export let models: HermesRoutingModel[] = [];
	export let authProviders: HermesAuthProvider[] = [];
	export let history: HermesRoutingHistoryEntry[] = [];
	export let probes: Record<string, ProbeState> = {};
	export let selectedOAuthModel = '';
	export let main = '';
	export let routingRefreshing = false;
	export let confirmRollback = '';
	export let saving = false;
	export let dirty = false;
	export let syncState: HermesModelSyncState | null = null;
	export let syncPreview: HermesModelSyncResult | null = null;
	export let syncPreviewing = false;
	export let syncApplying = false;
	export let syncError = '';
	export let probe: (id: string) => void;
	export let probeAll: () => void;
	export let refreshRoutingModels: () => void;
	export let setMain: (id: string) => void;
	export let askRollback: (id: string) => void;
	export let rollback: (id: string) => void;
	export let openModelSyncPreview: () => void = () => {};
	export let cancelModelSyncPreview: () => void = () => {};
	export let confirmModelSync: () => void = () => {};

	$: customModels = models.filter((m) => m.auth_kind !== 'oauth');
	$: oauthModels = models.filter((m) => m.auth_kind === 'oauth');
	$: anyProbing = Object.values(probes).some((p) => p.state === 'run');
	$: failed = models.filter((m) => probes[m.id]?.state === 'fail');
	$: hasVisibleSyncChanges =
		!!syncPreview &&
		[
			syncPreview.added,
			syncPreview.updated,
			syncPreview.removed,
			syncPreview.protected,
			syncPreview.ua_changes,
			syncPreview.image_changes,
			syncPreview.routes_retargeted,
			syncPreview.manual_kept,
			syncPreview.env_writes
		].some((list) => !!list?.length);

	const probeText = (p?: ProbeState) =>
		!p
			? '未测'
			: p.state === 'run'
				? '测试中'
				: p.state === 'ok'
					? `${((p.ms ?? 0) / 1000).toFixed(1)}s`
					: '不通';
	const probeTitle = (p?: ProbeState) =>
		!p ? '' : p.state === 'ok' ? (p.reply ? `回复：${p.reply}` : '连通正常') : (p.error ?? '');

	const timeText = (at: number) => {
		const d = new Date(at * 1000);
		const pad = (n: number) => String(n).padStart(2, '0');
		return `${d.getMonth() + 1}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
	};
</script>

<GatewayVersions />

<section class="glass-item hr-card" data-section="models" data-jump="models">
	<header class="hr-card-head">
		<div class="hr-card-heading">
			<h3 class="hr-card-title">可用模型</h3>
			<p class="hr-card-hint">
				实时读取 Hermes 网关模型和已登录账号的模型；「测试」会发一条真实的小请求。
			</p>
		</div>
		<div class="hr-head-actions">
			<button
				type="button"
				class="halo-wb-opt hr-nowrap"
				disabled={syncPreviewing || syncApplying || saving}
				title="预览并从 HaloWebUI 连接配置同步聊天模型与 User-Agent"
				on:click={openModelSyncPreview}
				data-model-sync-btn
			>
				{#if syncPreviewing}
					检查中…
				{:else if syncState?.pending}
					从 HaloWebUI 同步（待同步）
				{:else}
					从 HaloWebUI 同步
				{/if}
			</button>
			{#if oauthModels.length > 0}
				<button
					type="button"
					class="hr-mini-btn hr-nowrap"
					disabled={routingRefreshing}
					title="重新拉取已登录账号的可用模型"
					on:click={refreshRoutingModels}
				>
					{routingRefreshing ? '刷新中…' : '刷新模型'}
				</button>
			{/if}
			<button
				type="button"
				class="halo-wb-opt hr-nowrap"
				disabled={anyProbing || !customModels.length}
				on:click={probeAll}>{anyProbing ? '测试中…' : '全部测试'}</button
			>
		</div>
	</header>
	{#if syncError}
		<div class="hr-sync-preview" data-model-sync-error>
			<p class="hr-probe-error">同步检查失败：{syncError}</p>
			<div class="hr-sync-actions">
				<button type="button" class="hr-mini-btn" on:click={cancelModelSyncPreview}>关闭</button>
				<button
					type="button"
					class="hr-mini-btn"
					disabled={syncPreviewing}
					on:click={openModelSyncPreview}>重试</button
				>
			</div>
		</div>
	{:else if syncPreview}
		<div class="hr-sync-preview" data-model-sync-preview>
			<div class="hr-sync-preview-head">
				<span class="hr-model-name">从 HaloWebUI 同步预览</span>
				{#if !syncPreview.has_changes && !syncPreview.protected.length}
					<span class="hr-tag hr-tag-on">已一致</span>
				{/if}
			</div>
			{#if !syncPreview.has_changes && !syncPreview.protected.length}
				<p class="hr-note">Hermes 已与 HaloWebUI 保持一致，没有需要同步的模型或 UA 改动。</p>
			{:else}
				<div class="hr-sync-groups">
					{#if syncPreview.added.length}
						<div class="hr-sync-group" data-sync-group="added">
							<div class="hr-sync-group-title">
								<span class="hr-tag hr-tag-on">新增 {syncPreview.added.length}</span>
							</div>
							<ul class="hr-sync-list">
								{#each syncPreview.added as item (item.id)}
									<li class="hr-sync-item">
										<span class="hr-model-name">{item.id}</span>
										<span class="hr-tag">{API_MODE_LABELS[item.api_mode] ?? item.api_mode}</span>
										{#if item.connection_name}<span class="hr-tag">{item.connection_name}</span>{/if}
										{#if item.env_action === 'create'}<span class="hr-tag hr-tag-warn">写入新密钥</span>{/if}
									</li>
								{/each}
							</ul>
						</div>
					{/if}
					{#if syncPreview.updated.length}
						<div class="hr-sync-group" data-sync-group="updated">
							<div class="hr-sync-group-title">
								<span class="hr-tag hr-tag-halo">更新 {syncPreview.updated.length}</span>
							</div>
							<ul class="hr-sync-list">
								{#each syncPreview.updated as item (item.id)}
									<li class="hr-sync-item">
										<span class="hr-model-name">{item.id}</span>
										<span class="hr-sync-meta">{item.changes.join('、')}</span>
									</li>
								{/each}
							</ul>
						</div>
					{/if}
					{#if syncPreview.removed.length}
						<div class="hr-sync-group" data-sync-group="removed">
							<div class="hr-sync-group-title">
								<span class="hr-tag hr-tag-danger">删除 {syncPreview.removed.length}</span>
							</div>
							<ul class="hr-sync-list">
								{#each syncPreview.removed as item (item.id)}
									<li class="hr-sync-item">
										<span class="hr-model-name">{item.id}</span>
									</li>
								{/each}
							</ul>
						</div>
					{/if}
					{#if syncPreview.protected.length}
						<div class="hr-sync-group hr-sync-protected" data-sync-group="protected">
							<div class="hr-sync-group-title">
								<span class="hr-tag hr-tag-warn">被保护跳过 {syncPreview.protected.length}</span>
							</div>
							<ul class="hr-sync-list">
								{#each syncPreview.protected as item (item.id)}
									<li class="hr-sync-item">
										<span class="hr-model-name">{item.id}</span>
										<span class="hr-sync-reason">{item.reason}</span>
									</li>
								{/each}
							</ul>
						</div>
					{/if}
				</div>
				{#if syncPreview.ua_changes.length}
					<p class="hr-sync-ua-note">
						UA 映射更新：{syncPreview.ua_changes
							.map((c) => `${c.key}→${c.after ?? '移除'}`)
							.join('、')}
					</p>
				{/if}
				{#if syncPreview.routes_retargeted?.length}
					<p class="hr-sync-ua-note" data-model-sync-routes>
						兜底链跟着改：{syncPreview.routes_retargeted
							.map((c) => `${c.where} 的 ${c.id}（${c.changes.join('、')}）`)
							.join('；')}
					</p>
				{/if}
				{#if syncPreview.manual_kept?.length}
					<p class="hr-sync-ua-note" data-model-sync-manual>
						保留 Hermes 里手改的参数：{syncPreview.manual_kept
							.map((c) => `${c.id}（${c.keys.join('、')}）`)
							.join('；')}
					</p>
				{/if}
				{#if !hasVisibleSyncChanges}
					<p class="hr-note" data-model-sync-bookkeeping>模型不变，只更新同步记录。</p>
				{/if}
				{#if syncPreview.image_changes?.length}
					<p class="hr-sync-ua-note" data-model-sync-image>
						生图引擎：{syncPreview.image_changes
							.map((c) => `${c.engine} 改用 ${c.connection_name}/${c.model}（${c.changes.join('、')}）`)
							.join('；')}
					</p>
				{/if}
			{/if}
			<div class="hr-sync-actions">
				<button
					type="button"
					class="hr-mini-btn"
					disabled={syncApplying}
					on:click={cancelModelSyncPreview}>取消</button
				>
				{#if syncPreview.has_changes || syncState?.pending}
					<button
						type="button"
						class="halo-wb-opt hr-nowrap"
						disabled={syncApplying}
						on:click={confirmModelSync}
						data-model-sync-confirm
					>
						{syncApplying ? '同步中…' : syncPreview.has_changes ? '确认同步' : '确认并清除待同步'}
					</button>
				{/if}
			</div>
		</div>
	{/if}
	<div class="hr-models">
		{#each customModels as m (m.id)}
			<div class="hr-model" data-model={m.id} data-main={m.id === main ? '' : undefined}>
				<span class="hr-dot" data-family={modelFamily(m.id)} aria-hidden="true"></span>
				<span class="hr-model-name">{m.id}</span>
				<span class="hr-tag">{API_MODE_LABELS[m.api_mode] ?? m.api_mode}</span>
				{#if m.managed_by_halowebui}
					<span
						class="hr-tag hr-tag-halo"
						data-halo-managed
						title={m.halo_connection ? `来自 HaloWebUI 连接：${m.halo_connection}` : '由 HaloWebUI 同步管理'}
						>来自 HaloWebUI</span
					>
				{/if}
				{#if m.vision}<span class="hr-tag hr-tag-on">原生看图</span>{/if}
				{#if m.id === main}<span class="hr-tag hr-tag-main">主模型</span>{/if}
				<span class="flex-1"></span>
				<span
					class="hr-probe"
					data-state={probes[m.id]?.state ?? 'idle'}
					title={probeTitle(probes[m.id])}>{probeText(probes[m.id])}</span
				>
				<button
					type="button"
					class="hr-mini-btn"
					disabled={probes[m.id]?.state === 'run'}
					on:click={() => probe(m.id)}>测试</button
				>
			</div>
		{/each}
	</div>
	{#if oauthModels.length > 0}
		<div class="hr-oauth-box" data-oauth-models>
			<div class="hr-oauth-head">
				<span class="hr-dot" data-family="gpt" aria-hidden="true"></span>
				<span class="hr-model-name"
					>{authProviders.map((p) => p.label).join(' / ') || '已登录账号'}</span
				>
				<span class="hr-tag hr-tag-on">已登录</span>
				<span class="hr-tag">{oauthModels.length} 个模型</span>
			</div>
			<div class="hr-oauth-controls">
				<select
					class="glass-input hr-select"
					aria-label="已登录账号模型"
					bind:value={selectedOAuthModel}
				>
					{#each oauthModels as m (m.id)}
						<option value={m.id}>{modelLabel(m.id)}</option>
					{/each}
				</select>
				<span
					class="hr-probe"
					data-state={probes[selectedOAuthModel]?.state ?? 'idle'}
					title={probeTitle(probes[selectedOAuthModel])}
					>{probeText(probes[selectedOAuthModel])}</span
				>
				<button
					type="button"
					class="hr-mini-btn hr-nowrap"
					disabled={!selectedOAuthModel || probes[selectedOAuthModel]?.state === 'run'}
					on:click={() => probe(selectedOAuthModel)}>测试</button
				>
				<button
					type="button"
					class="hr-mini-btn hr-nowrap"
					disabled={!selectedOAuthModel || main === selectedOAuthModel}
					on:click={() => selectedOAuthModel && setMain(selectedOAuthModel)}
				>
					{main === selectedOAuthModel ? '已是主模型' : '设为默认主模型'}
				</button>
			</div>
		</div>
	{/if}
	{#each failed as m (m.id)}
		<p class="hr-probe-error">{modelLabel(m.id)}：{probes[m.id]?.error}</p>
	{/each}
</section>

<section class="glass-item hr-card" data-section="history" data-jump="history">
	<header class="hr-card-head">
		<div class="hr-card-heading">
			<h3 class="hr-card-title">改动记录</h3>
			<p class="hr-card-hint">
				每次保存前都备份了整份配置；回滚只恢复模型这几项，「AGY 优先」的改动不记在这里。
			</p>
		</div>
	</header>
	{#if history.length === 0}
		<p class="hr-note">还没有网页上的改动。</p>
	{:else}
		<ul class="hr-history">
			{#each history as h (h.id)}
				<li class="hr-history-row" data-history={h.id}>
					<span class="hr-history-time">{timeText(h.at)}</span>
					<span class="hr-tag">{historySourceLabel(h.source)}</span>
					<span class="hr-history-changes">
						{#each h.changes as c}<span>{describeChange(c)}</span>{/each}
					</span>
					{#if confirmRollback === h.id}
						{#if h.kind === 'model_sync'}
							<span class="hr-sync-reason" data-rollback-sync-note
								>只改 Hermes：HaloWebUI 的连接也要改回，否则下次同步又会恢复</span
							>
						{/if}
						<button
							type="button"
							class="hr-mini-btn hr-danger"
							disabled={saving}
							on:click={() => rollback(h.id)}>确认回滚</button
						>
					{:else}
						<button
							type="button"
							class="hr-mini-btn"
							disabled={saving || dirty}
							title={dirty ? '先保存或放弃当前改动' : '恢复成这次改动之前'}
							on:click={() => askRollback(h.id)}>回滚</button
						>
					{/if}
				</li>
			{/each}
		</ul>
	{/if}
</section>
