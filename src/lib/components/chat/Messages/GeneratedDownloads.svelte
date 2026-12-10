<script lang="ts">
	/** Files a tool made that the reply does not link itself: one download chip each. */
	import ArrowDownTray from '$lib/components/icons/ArrowDownTray.svelte';
	import { unlinkedGeneratedDownloads, type GeneratedMessageFile } from '$lib/utils/generated-file-links';
	export let files: GeneratedMessageFile[] = [];
	export let content = '';
	$: downloads = unlinkedGeneratedDownloads(files, content);
	const chip =
		'inline-flex max-w-full items-center gap-1.5 rounded-lg border border-gray-200 px-2.5 py-1 font-medium dark:border-gray-700';
</script>

{#if downloads.length}
	<div data-generated-downloads class="my-2 flex flex-wrap gap-1.5 text-xs" role="group" aria-label="生成的文件">
		{#each downloads as file (file.key)}
			{#if file.href}
				<a data-generated-download href={file.href} download={file.name} target="_blank" rel="noopener noreferrer" title="下载 {file.name}"
					class="{chip} !text-gray-700 !no-underline transition hover:bg-gray-50 dark:!text-gray-200 dark:hover:bg-gray-850">
					<ArrowDownTray className="size-3.5 shrink-0" />
					<span class="truncate">{file.name}</span>
				</a>
			{:else}
				<span class="{chip} border-dashed text-gray-500 dark:text-gray-400"><span class="truncate">{file.name}</span><span class="shrink-0 font-normal">（未提供下载链接）</span></span>
			{/if}
		{/each}
	</div>
{/if}
