<script lang="ts">
	import type { HermesStatusSnapshot } from '$lib/apis/hermes';
	import { formatCheckLabel, formatPlatformLabel, summarizeChecks } from '$lib/utils/hermes-admin';

	export let status: HermesStatusSnapshot | null;
	export let loading: boolean;
	export let error: string;
	export let onRefresh: () => void;
	export let onOpenCapabilities: () => void;

	const states: Record<string, string> = {
		running: '运行中',
		starting: '启动中',
		draining: '排空中',
		stopping: '停止中',
		stopped: '已停止',
		startup_failed: '启动失败',
		degraded: '降级',
		unknown: '未知',
		connected: '已连接',
		connecting: '连接中',
		disconnected: '已断开',
		retrying: '重试中',
		fatal: '连接失败',
		paused: '已暂停',
		ok: '正常'
	};
	const shortcuts = [
		['/workspace/schedules', '定时任务'],
		['/settings/analytics', '后台任务与额度'],
		['/settings/haloclaw', '消息网关'],
		['/teams', '协作台']
	];
	$: summary = summarizeChecks(status?.checks ?? {});
</script>

<section class="glass-item mb-3 space-y-2 px-4 py-3 text-xs" aria-label="Hermes 运行态">
	<div class="flex flex-wrap items-center gap-2" aria-live="polite">
		<strong class="text-sm">网关运行态</strong>
		{#if error}
			<span class="text-rose-500">无法读取 · {error}</span>
		{:else if status}
			<span
				class:text-emerald-600={status.status === 'ok'}
				class:text-amber-600={status.status !== 'ok'}
			>
				● {states[status.status] ?? status.status}
			</span>
			{#if status.version}<span>Hermes {status.version}</span>{/if}
			<span
				>{states[status.gateway_state] ?? status.gateway_state}{status.gateway_busy
					? ' · 繁忙'
					: ''}</span
			>
			<span>活跃 Agent {status.active_agents ?? '—'}</span>
			<button
				class="halo-wb-opt"
				type="button"
				on:click={onOpenCapabilities}
				class:text-emerald-600={!summary.degradedKeys.length}
				class:text-rose-500={!!summary.degradedKeys.length}
			>
				就绪 {summary.okCount}/{summary.total}
				{#if summary.degradedKeys.length}
					· {summary.degradedKeys.map(formatCheckLabel).join('、')}{/if}
			</button>
			{#each status.platforms as platform}
				<span
					class="platform rounded-full border px-2 py-0.5"
					class:connected={['connected', 'ok', 'running'].includes(platform.state)}
					title={platform.error ?? undefined}
				>
					{formatPlatformLabel(platform.id)} · {states[platform.state] ?? platform.state}
				</span>
			{/each}
		{/if}
		<button type="button" class="halo-wb-opt ml-auto" on:click={onRefresh} disabled={loading}>
			{loading ? '读取状态中…' : error ? '重试' : '刷新状态'}
		</button>
	</div>
	<nav class="flex flex-wrap gap-x-4 gap-y-1" aria-label="Hermes 快捷入口">
		{#each shortcuts as [href, label]}<a class="py-1 underline" {href}>{label}</a>{/each}
		<button class="py-1 underline" type="button" on:click={onOpenCapabilities}
			>查看能力与工具集</button
		>
	</nav>
</section>

<style>
	section {
		overflow-wrap: anywhere;
	}
	.platform::before {
		content: '';
		display: inline-block;
		width: 0.45rem;
		height: 0.45rem;
		margin-right: 0.2rem;
		border-radius: 50%;
		background: var(--color-amber-500, #d97706);
	}
	.connected::before {
		background: var(--color-emerald-500, #059669);
	}
</style>
