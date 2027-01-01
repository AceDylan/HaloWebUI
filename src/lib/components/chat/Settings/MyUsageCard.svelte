<script lang="ts">
	// 我的用量: the signed-in member's own replies in the last 30 days, total and by model, so
	// anyone can see how much they use without the admin's 用量统计 page. Hidden when the server
	// has analytics turned off (the read answers 403).
	import { onMount } from 'svelte';

	import { models, user } from '$lib/stores';
	import { playOn } from '$lib/components/orbit/on';
	import { getMyUsage, type MyUsage } from '$lib/apis/analytics';
	import { buildModelIdentityLookup, parseModelSelectionId } from '$lib/utils/model-identity';
	import { getModelChatDisplayName } from '$lib/utils/model-display';

	const DAYS = 30;
	const SHOWN = 5;

	let usage: MyUsage | null = null;
	let state: 'loading' | 'ready' | 'failed' | 'off' = 'loading';

	$: byId = buildModelIdentityLookup($models ?? []).byId;

	const modelName = (id: string | null) => {
		if (!id) return '其他';
		const model = byId.get(id);
		if (model) return getModelChatDisplayName(model);
		const parsed = parseModelSelectionId(id);
		if (parsed) return parsed.modelId;
		const dot = id.indexOf('.');
		return dot > 0 ? id.slice(dot + 1) : id;
	};

	const tokens = (n: number) =>
		n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)} 百万` : n >= 10_000 ? `${(n / 10_000).toFixed(1)} 万` : `${n}`;

	const load = async () => {
		state = 'loading';
		try {
			usage = await getMyUsage(localStorage.token, DAYS);
			state = 'ready';
		} catch (error) {
			state = String(error ?? '').includes('disabled') ? 'off' : 'failed';
		}
	};

	onMount(load);
</script>

{#if state !== 'off'}
	<section class="glass-section p-5" data-my-usage>
		<div class="text-base font-semibold text-gray-800 dark:text-gray-100">我的用量</div>
		<div class="mt-0.5 text-xs leading-5 text-gray-500 dark:text-gray-400">最近 {DAYS} 天你自己收到的回复，按模型算。</div>

		{#if state === 'loading'}
			<div class="mt-3 text-xs text-gray-500 dark:text-gray-400">正在读取…</div>
		{:else if state === 'failed'}
			<div class="mt-3 flex items-center gap-2 text-xs text-gray-600 dark:text-gray-300">
				没读到用量。
				<button type="button" class="underline" on:click={load} data-my-usage-retry>重试</button>
			</div>
		{:else if usage && usage.message_count === 0}
			<div class="mt-3 text-xs text-gray-500 dark:text-gray-400" data-my-usage-empty>最近 {DAYS} 天还没有回复记录。</div>
		{:else if usage}
			<div class="mt-3 flex gap-6" data-my-usage-total>
				<div>
					<div class="text-xl font-semibold tabular-nums text-gray-900 dark:text-gray-100">{usage.message_count}</div>
					<div class="text-2xs text-gray-500 dark:text-gray-400">条回复</div>
				</div>
				<div>
					<div class="text-xl font-semibold tabular-nums text-gray-900 dark:text-gray-100">{tokens(usage.total_tokens)}</div>
					<div class="text-2xs text-gray-500 dark:text-gray-400">tokens</div>
				</div>
			</div>
			<ul class="mt-3 space-y-1 text-xs text-gray-600 dark:text-gray-300">
				{#each usage.models.slice(0, SHOWN) as row (row.model ?? '')}
					<li class="flex items-center gap-2" data-my-usage-model>
						<span class="min-w-0 flex-1 truncate">{modelName(row.model)}</span>
						<span class="shrink-0 tabular-nums">{row.message_count} 条 · {tokens(row.total_tokens)} tokens</span>
					</li>
				{/each}
				{#if usage.models.length > SHOWN}
					<li class="text-gray-400">还有 {usage.models.length - SHOWN} 个模型</li>
				{/if}
			</ul>
			{#if $playOn && $user?.id}
				{#await import('$lib/components/orbit/PilotLicenseBar.svelte') then { default: PilotLicenseBar }}
					<PilotLicenseBar
						messageCount={usage.message_count}
						totalTokens={usage.total_tokens}
						models={usage.models}
						resolveName={modelName}
						owner={$user.id}
					/>
				{:catch}<!-- optional play layer -->{/await}
			{/if}
		{/if}
	</section>
{/if}
