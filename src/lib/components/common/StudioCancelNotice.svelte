<script lang="ts">
	import type { createStudioCancel } from '$lib/utils/studio-cancel';
	export let receipt: ReturnType<typeof createStudioCancel>;
</script>
{#if $receipt}
	<div role="status" class="space-y-2 rounded-xl bg-amber-500/10 p-3 text-sm" data-studio-cancel-pending>
		<strong>增强取消待确认</strong><p>{$receipt.message}</p>
		{#if $receipt.memoryOnly}<p>浏览器未能保存任务编号。请先留在本页，编号：{$receipt.id}</p>{/if}
		<div class="flex flex-wrap gap-2">
			<button type="button" class="workspace-secondary-button text-xs" disabled={$receipt.busy} on:click={() => receipt.check()} data-studio-cancel-read>查询原任务</button>
			<button type="button" class="workspace-secondary-button text-xs" disabled={$receipt.busy} on:click={() => receipt.check(true)} data-studio-cancel-retry>重试取消</button>
			{#if $receipt.missing}<button type="button" class="workspace-secondary-button text-xs" on:click={receipt.forgetMissing}>仅停止追踪（不等于取消）</button>{/if}
		</div>
	</div>
{/if}
