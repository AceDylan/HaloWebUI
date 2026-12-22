<script lang="ts">
	import type { SavedWork } from '$lib/apis/personal';
	import { getDeviceId } from '$lib/utils/chat-cloud-draft';
	import ConfirmDialog from '$lib/components/common/ConfirmDialog.svelte';

	export let draft: SavedWork | null = null;
	export let hasLocalContent = false;
	export let busy = false;
	export let deviceId = '';
	export let onApply: (row: SavedWork) => void = () => {};
	export let onDismiss: (row: SavedWork) => void = () => {};

	let showConfirm = false;

	const resolveDeviceId = () => deviceId || getDeviceId();

	const formatRelativeTime = (epochSeconds: number | undefined): string => {
		if (!epochSeconds || !Number.isFinite(epochSeconds)) return '';
		const diffSec = Math.max(0, Math.floor(Date.now() / 1000 - epochSeconds));
		if (diffSec < 60) return '刚刚';
		const mins = Math.floor(diffSec / 60);
		if (mins < 60) return `${mins} 分钟前`;
		const hours = Math.floor(mins / 60);
		if (hours < 24) return `${hours} 小时前`;
		const days = Math.floor(hours / 24);
		if (days < 30) return `${days} 天前`;
		return new Date(epochSeconds * 1000).toLocaleDateString();
	};

	$: sameDevice = Boolean(draft?.device_id && draft.device_id === resolveDeviceId());
	$: sourceText = sameDevice
		? '上次没发完的草稿'
		: `来自${draft?.device || '其他设备'}的草稿`;
	$: timeText = formatRelativeTime(draft?.at);
	$: previewText = draft
		? (draft.text ?? '').trim().replace(/\s+/g, ' ').slice(0, 60) || draft.title || '附件草稿'
		: '';
	$: attachmentCount = draft?.attachments?.length ?? 0;
	$: missingCount = draft ? Math.max(0, (draft.files?.length ?? 0) - attachmentCount) : 0;

	const requestApply = () => {
		if (!draft || busy) return;
		if (hasLocalContent) {
			showConfirm = true;
		} else {
			onApply(draft);
		}
	};

	const confirmApply = () => {
		if (!draft) return;
		showConfirm = false;
		onApply(draft);
	};
</script>

{#if draft}
	<ConfirmDialog
		bind:show={showConfirm}
		title="载入账号草稿？"
		message="当前输入框里已有未发送的内容，载入后将替换现有文字和附件。"
		cancelLabel="取消"
		confirmLabel="替换并载入"
		onConfirm={confirmApply}
	/>

	<div
		role="status"
		aria-live="polite"
		data-cloud-draft-banner
		class="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-primary-200/70 bg-primary-50/70 px-3 py-2 text-xs text-gray-800 dark:border-primary-500/30 dark:bg-primary-950/35 dark:text-gray-100"
	>
		<div class="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5">
			<span class="shrink-0 font-medium text-primary-700 dark:text-primary-300">
				{sourceText}{#if timeText} · {timeText}{/if}
			</span>
			<span class="min-w-0 truncate text-gray-600 dark:text-gray-300">
				{previewText}
			</span>
			{#if attachmentCount > 0}
				<span class="shrink-0 text-gray-500 dark:text-gray-400">
					· {attachmentCount} 个附件
				</span>
			{/if}
			{#if missingCount > 0}
				<span class="shrink-0 text-amber-700 dark:text-amber-300">
					· {missingCount} 个附件已失效
				</span>
			{/if}
		</div>

		<div class="flex shrink-0 items-center gap-1.5">
			<button
				type="button"
				class="workspace-chip min-h-9 border-primary-300/70 bg-white/90 text-primary-700 hover:bg-primary-50 dark:border-primary-500/40 dark:bg-primary-900/40 dark:text-primary-200 dark:hover:bg-primary-900/60"
				disabled={busy}
				on:click={requestApply}
			>
				载入
			</button>
			<button
				type="button"
				class="workspace-chip min-h-9"
				disabled={busy}
				on:click={() => {
					if (draft && !busy) onDismiss(draft);
				}}
			>
				忽略
			</button>
		</div>
	</div>
{/if}
