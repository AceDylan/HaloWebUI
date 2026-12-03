<script lang="ts">
	// 「模型库」: the models hermes can route to (its gateway models and the logged-in accounts'
	// models), each with a real one-request probe, and the history of saved routing changes with
	// a confirmed rollback. Probes and the draft belong to HermesRouting.svelte.
	import type {
		HermesAuthProvider,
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
	export let probe: (id: string) => void;
	export let probeAll: () => void;
	export let refreshRoutingModels: () => void;
	export let setMain: (id: string) => void;
	export let askRollback: (id: string) => void;
	export let rollback: (id: string) => void;

	$: customModels = models.filter((m) => m.auth_kind !== 'oauth');
	$: oauthModels = models.filter((m) => m.auth_kind === 'oauth');
	$: anyProbing = Object.values(probes).some((p) => p.state === 'run');
	$: failed = models.filter((m) => probes[m.id]?.state === 'fail');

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

<section class="glass-item hr-card" data-section="models" data-jump="models">
	<header class="hr-card-head">
		<div class="hr-card-heading">
			<h3 class="hr-card-title">可用模型</h3>
			<p class="hr-card-hint">
				实时读取 Hermes 网关模型和已登录账号的模型；「测试」会发一条真实的小请求。
			</p>
		</div>
		<div class="hr-head-actions">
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
	<div class="hr-models">
		{#each customModels as m (m.id)}
			<div class="hr-model" data-model={m.id} data-main={m.id === main ? '' : undefined}>
				<span class="hr-dot" data-family={modelFamily(m.id)} aria-hidden="true"></span>
				<span class="hr-model-name">{m.id}</span>
				<span class="hr-tag">{API_MODE_LABELS[m.api_mode] ?? m.api_mode}</span>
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
