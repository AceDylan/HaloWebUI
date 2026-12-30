<script lang="ts">
	import { toast } from 'svelte-sonner';
	import { formatError } from '$lib/utils/format-error';
	import { taskWindowOpen, taskWindowSupport, toggleTaskWindow } from '$lib/utils/task-window';

	/** Opens / closes 置顶小窗 (utils/task-window.ts); nothing where the browser has no such window. */
	let className = '';
	export { className as class };
	export let onOpened: () => void = () => {};

	const support = taskWindowSupport();

	const toggle = async () => {
		if (support === 'embedded') {
			toast.info('在 Hub 里打不开置顶小窗', {
				description: '浏览器只允许单独打开的网页弹小窗。单独打开 HaloWebUI 后再点一次。',
				action: { label: '单独打开', onClick: () => window.open(location.href, '_blank') }
			});
			return;
		}
		try {
			await toggleTaskWindow();
			if ($taskWindowOpen) onOpened();
		} catch (error) {
			toast.error(`小窗没有打开：${formatError(error)}`);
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
