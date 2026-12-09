<script lang="ts">
	import { toast } from 'svelte-sonner';
	import { copyToClipboard } from '$lib/utils';
	import { getVaultNote } from '$lib/apis/vault';
	import type { VideoTask } from '$lib/apis/video-studio';
	import { validIdeaPath, videoBacklink } from './video-idea';
	export let task: VideoTask;
	let reading = false, shown = false, text = '', error = '';
	$: md = videoBacklink(task, typeof window === 'undefined' ? '' : window.location.origin);
	const preview = async () => {
		if (shown) { shown = false; return; }
		if (reading || !validIdeaPath(task.ideaNote)) return;
		reading = true; error = '';
		try {
			const note = await getVaultNote(localStorage.token, task.ideaNote);
			text = note.content + (note.truncated ? '\n（只展示部分正文）' : '');
			shown = true;
		} catch { error = '原选题无法读取，可能已移动或没有访问权限。'; }
		finally { reading = false; }
	};
</script>
{#if validIdeaPath(task.ideaNote)}
	<div class="wb-shell-foot space-y-1 break-all text-xs" data-video-idea-result>
		<span>原选题：{task.ideaNote}</span>
		<button type="button" class="tm-btn-ghost" disabled={reading} on:click={preview}>{shown ? '收起原选题' : '查看原选题'}</button>
		{#if md}
			<button type="button" class="tm-btn-ghost" data-video-idea-copy
				on:click={async () => { if (await copyToClipboard(md)) toast.success('已复制，可手动粘贴到原选题'); else toast.error('未能复制，请检查剪贴板权限'); }}>复制成片回链（Markdown）</button>
		{/if}
		{#if error}<p>{error}</p>{/if}
		{#if shown}<pre class="max-h-52 overflow-auto whitespace-pre-wrap">{text}</pre>{/if}
	</div>
{/if}
