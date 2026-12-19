<script lang="ts">
	// The gateway in one row of chips in the page head: state, version, each messaging platform.
	// Many connected platforms fold into one chip; the ones with a problem always stay visible.
	// Reading it never holds up (or fails) the routing below.
	import { createEventDispatcher } from 'svelte';
	import RefreshCw from 'lucide-svelte/icons/refresh-cw';
	import type { HermesStatusSnapshot } from '$lib/apis/hermes';
	import { HERMES_ERRORS_HREF, summarizeGateway } from '$lib/utils/hermes-admin';
	import { foldPlatforms } from '$lib/utils/hermes-routing-nav';

	export let status: HermesStatusSnapshot | null = null;
	export let error = '';
	export let loading = false;

	const dispatch = createEventDispatcher<{ retry: void }>();

	$: gateway = status ? summarizeGateway(status) : null;
	$: platforms = gateway ? foldPlatforms(gateway.platforms) : { shown: [], folded: [] };
</script>

<div class="hr-gw" role="status" aria-label="Hermes 网关状态" data-hermes-gateway>
	{#if error}
		<span class="hr-gw-core" data-tone="down" title={error}>
			<span class="hr-gw-pulse" aria-hidden="true"></span>网关连不上
		</span>
		<button
			type="button"
			class="hr-mini-btn hr-gw-retry"
			disabled={loading}
			on:click={() => dispatch('retry')}
			data-hermes-gateway-retry
		>
			<RefreshCw class="size-3" strokeWidth={2.25} aria-hidden="true" />
			<span>{loading ? '重试中…' : '重试'}</span>
		</button>
		<a class="hr-gw-chip" data-tone="down" href={HERMES_ERRORS_HREF} data-hermes-errors-link>看报错</a>
	{:else if gateway}
		<span class="hr-gw-core" data-tone={gateway.tone}>
			<span class="hr-gw-pulse" aria-hidden="true"></span>{gateway.label}
		</span>
		{#if gateway.version}
			<span class="hr-gw-chip hr-gw-version" title="Hermes 版本"
				><span class="hr-gw-vname">Hermes </span>{gateway.version}</span
			>
		{/if}
		{#if gateway.gatewayState}
			<span class="hr-gw-chip" data-tone="warn">{gateway.gatewayState}</span>
		{/if}
		{#if gateway.notReady.length}
			<span class="hr-gw-chip hr-gw-wrap" data-tone="warn" title="就绪检查没通过的项">
				未就绪 · {gateway.notReady.join('、')}
			</span>
		{/if}
		{#if gateway.tone !== 'ok'}
			<a class="hr-gw-chip" data-tone="warn" href={HERMES_ERRORS_HREF} data-hermes-errors-link
				>看报错</a
			>
		{/if}
		{#if platforms.folded.length}
			<span
				class="hr-gw-chip"
				data-tone="ok"
				data-platform-fold
				title={platforms.folded.map((platform) => platform.label).join('、')}
			>
				<span class="hr-gw-led" aria-hidden="true"></span>{platforms.folded.length} 个平台已连接
			</span>
		{/if}
		{#each platforms.shown as platform (platform.id)}
			<span
				class="hr-gw-chip"
				data-tone={platform.tone}
				data-platform={platform.id}
				title="{platform.label}{platform.state}{platform.error ? `：${platform.error}` : ''}"
			>
				<span class="hr-gw-led" aria-hidden="true"></span>{platform.label}
				{#if platform.tone !== 'ok'}<span class="hr-gw-sub">{platform.state}</span>{/if}
			</span>
		{/each}
	{:else}
		<span class="hr-gw-core" data-tone="idle">
			<span class="hr-gw-pulse" aria-hidden="true"></span>读取网关状态…
		</span>
	{/if}
</div>
