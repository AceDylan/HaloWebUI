<script lang="ts">
	/**
	 * What a page shows when its list could not load (instead of a spinner that never ends): the
	 * workspace's empty-state panel, the reason, and 「重试」.
	 */
	export let message = '';
	export let onRetry: () => void;
	let retrying = false;
	const retry = async () => {
		retrying = true;
		try {
			await onRetry();
		} finally {
			retrying = false;
		}
	};
</script>

<div class="workspace-empty-state" role="alert">
	<p class="text-sm font-medium text-gray-700 dark:text-gray-200">加载失败</p>
	{#if message}
		<p class="mt-1 max-w-md break-words text-xs text-gray-500 dark:text-gray-400">{message}</p>
	{/if}
	<button
		type="button"
		class="workspace-secondary-button mt-3 text-xs"
		disabled={retrying}
		on:click={retry}
	>
		{retrying ? '正在重试…' : '重试'}
	</button>
</div>
