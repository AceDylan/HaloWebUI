<script lang="ts">
	import { copyToClipboard } from '$lib/utils';
	import { toast } from 'svelte-sonner';
	export let text = '';
</script>

{#if text}
	<div role="alert" class="mx-auto w-full max-w-3xl px-4 py-2 text-sm" data-unsent-handoff>
		<p>浏览器没能保存交接内容，已停留在本页。可以复制后再切换模式。</p>
		<textarea readonly value={text} aria-label="待交接内容" class="mt-1 w-full rounded-lg border bg-transparent p-2"></textarea>
		<button type="button" class="underline" on:click={async () => {
			try { if (await copyToClipboard(text)) { toast.success('已复制'); return; } } catch { /* text remains selectable */ }
			toast.error('无法访问剪贴板，请选中上面的内容复制');
		}}>复制交接内容</button>
		<button type="button" class="ml-3 underline" on:click={() => text = ''}>收起</button>
	</div>
{/if}
