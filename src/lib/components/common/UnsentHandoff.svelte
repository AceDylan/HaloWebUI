<script lang="ts">
	import { copyToClipboard } from '$lib/utils';
	import { toast } from 'svelte-sonner';
	export let text = '';
</script>

{#if text}
	<div role="alert" class="mx-auto w-full max-w-3xl px-4 py-2" data-unsent-handoff>
		<div class="space-y-2 rounded-xl border border-amber-500/20 bg-amber-500/[0.07] px-3 py-2 text-xs text-amber-900 dark:text-amber-100">
		<p>浏览器没能保存要带过去的内容，所以留在了这一页。复制下面的内容，再自己切换过去。</p>
		<textarea readonly value={text} aria-label="待交接内容" rows="4" class="tm-scroll w-full resize-y rounded-lg border border-amber-500/20 bg-transparent p-2 leading-5 outline-none"></textarea>
		<div class="flex flex-wrap gap-2">
		<button type="button" class="dc-chip" on:click={async () => {
			try { if (await copyToClipboard(text)) { toast.success('已复制'); return; } } catch { /* text remains selectable */ }
			toast.error('无法访问剪贴板，请选中上面的内容复制');
		}}>复制交接内容</button>
		<button type="button" class="dc-chip" on:click={() => text = ''}>收起</button>
		</div>
		</div>
	</div>
{/if}
