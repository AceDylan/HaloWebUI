<script lang="ts">
	import { unlinkedGeneratedDownloads, type GeneratedMessageFile } from '$lib/utils/generated-file-links';
	export let files: GeneratedMessageFile[] = [];
	export let content = '';
	$: downloads = unlinkedGeneratedDownloads(files, content);
</script>

{#if downloads.length}
	<div data-generated-downloads class="my-2 grid gap-1 text-sm" aria-label="生成的文件">
		{#each downloads as file (file.key)}
			{#if file.href}
				<a data-generated-download href={file.href} download={file.name} target="_blank" rel="noopener noreferrer"
					class="w-fit max-w-full break-all rounded-md px-2 py-1.5 text-blue-600 underline dark:text-blue-300">下载 {file.name}</a>
			{:else}
				<span class="break-all text-gray-500">{file.name}（未提供下载链接）</span>
			{/if}
		{/each}
	</div>
{/if}
