<script lang="ts">
	import { getVideoTask, type LibraryVideo, type VideoTask } from '$lib/apis/video-studio';
	import { validIdeaPath } from './video-idea';
	import VideoIdeaResult from './VideoIdeaResult.svelte';
	export let video: LibraryVideo;
	let task: VideoTask | null = null;
	let busy = false, message = '';
	const lookup = async () => {
		if (!video.chatId || busy) return;
		busy = true; message = '';
		try {
			const t = await getVideoTask(localStorage.token, video.chatId);
			const version = t.videos.find(v => v.id === video.id && v.fileId === video.fileId);
			if (validIdeaPath(t.ideaNote) && version) task = {...t, videos: [version]};
			else message = '这版成片没有关联的原选题。';
		} catch (error) {
			message = (error as {status?: number})?.status === 404
				? '这版成片没有可访问的制作任务。' : '暂时无法查看，请重试。';
		} finally { busy = false; }
	};
</script>
{#if task}
	<VideoIdeaResult {task} />
{:else}
	<button type="button" class="workspace-secondary-button text-xs" disabled={busy} on:click={lookup}
		data-video-library-idea>{busy ? '查找中…' : '查看这版成片的原选题'}</button>
	{#if message}<span class="text-xs">{message}</span>{/if}
{/if}
