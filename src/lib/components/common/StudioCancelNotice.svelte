<script lang="ts">
	/** 取消增强 not confirmed yet: quiet while it is being checked, then what to do about it. */
	import type { createStudioCancel } from '$lib/utils/studio-cancel';
	import Spinner from '$lib/components/common/Spinner.svelte';
	export let receipt: ReturnType<typeof createStudioCancel>;
</script>

{#if $receipt && !$receipt.stalled}
	<div
		role="status"
		class="flex items-center gap-2 rounded-xl bg-gray-50 p-3 text-xs text-gray-700 ring-1 ring-gray-200/70 dark:bg-gray-900/60 dark:text-gray-200 dark:ring-white/10"
		data-studio-cancel-pending="checking"
	>
		<Spinner className="size-3.5" />
		<span>正在取消增强…</span>
	</div>
{:else if $receipt}
	<div
		role="status"
		class="space-y-2 rounded-xl border border-amber-500/20 bg-amber-500/[0.07] p-3 text-sm text-amber-900 dark:text-amber-100"
		data-studio-cancel-pending="stalled"
	>
		<p class="font-medium">还没确认增强已取消</p>
		<p class="text-xs leading-5">{$receipt.message}</p>
		{#if $receipt.memoryOnly}<p class="text-xs leading-5">浏览器没能保存任务编号，请先留在本页。编号：{$receipt.id}</p>{/if}
		<div class="flex flex-wrap gap-2">
			<button type="button" class="workspace-secondary-button text-xs" disabled={$receipt.busy} on:click={() => receipt.check()} data-studio-cancel-read>再查一次</button>
			<button type="button" class="workspace-secondary-button text-xs" disabled={$receipt.busy} on:click={() => receipt.check(true)} data-studio-cancel-retry>重试取消</button>
			<button type="button" class="workspace-secondary-button text-xs" disabled={$receipt.busy} on:click={receipt.forget} data-studio-cancel-forget>不再等待</button>
		</div>
	</div>
{/if}
