<script lang="ts">
	import { toast } from 'svelte-sonner';
	import { formatError } from '$lib/utils/format-error';
	import {
		HubSilentError,
		taskWindowOpen,
		taskWindowSupport,
		toggleTaskWindow
	} from '$lib/utils/task-window';

	/** Opens / closes 置顶小窗 (utils/task-window.ts); nothing where the browser has no such window. */
	let className = '';
	export { className as class };
	export let onOpened: () => void = () => {};

	const support = taskWindowSupport();

	const toggle = async () => {
		try {
			await toggleTaskWindow();
			if ($taskWindowOpen) onOpened();
		} catch (error) {
			if (support !== 'embedded') {
				toast.error(`小窗没有打开：${formatError(error)}`);
				return;
			}
			toast.error('小窗没有打开', {
				description:
					error instanceof HubSilentError
						? 'Hub 没有回应，可能还是旧版页面。刷新 Hub 后再点一次，或者单独打开 HaloWebUI。'
						: formatError(error),
				action: { label: '单独打开', onClick: () => window.open(location.href, '_blank') }
			});
		}
	};
</script>

{#if support !== 'no'}
	<button
		type="button"
		class={className}
		title="把正在跑的任务放进一个始终在最上层的小窗，切到别的软件也看得见"
		aria-pressed={$taskWindowOpen}
		on:click|stopPropagation={toggle}
		data-halo-task-window-toggle>{$taskWindowOpen ? '关闭小窗' : '置顶小窗'}</button
	>
{/if}
