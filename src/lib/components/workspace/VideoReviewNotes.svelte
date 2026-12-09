<script lang="ts">
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { toast } from 'svelte-sonner';
	import { clockLabel } from '$lib/utils/video-brief';
	import type { LibraryVideo } from '$lib/apis/video-studio';

	export let owner: string;
	export let video: LibraryVideo;
	export let player: HTMLVideoElement;
	type Note = { at: number; text: string };
	let notes: Note[] = [];
	let at: number | null = null;
	let text = '';
	const key = () => `halo.videoStudio.notes.v1::${encodeURIComponent(owner)}::${encodeURIComponent(video.id)}::${encodeURIComponent(video.fileId)}`;
	const read = (): Note[] => {
		const rows = JSON.parse(localStorage.getItem(key()) || '[]');
		return Array.isArray(rows) ? rows.filter((n) => Number.isFinite(n?.at) && n.at >= 0 && typeof n.text === 'string') : [];
	};
	onMount(() => { try { if (owner) notes = read(); } catch { /* private browsing */ } });
	const capture = () => {
		if (!player || !Number.isFinite(player.currentTime)) return;
		at = Math.max(0, Math.floor(player.currentTime * 10) / 10);
		player.pause?.();
	};
	const save = () => {
		if (!owner || at === null || !text.trim()) return;
		try {
			const rows = [...read(), {at, text: text.trim().slice(0, 1000)}];
			localStorage.setItem(key(), JSON.stringify(rows));
			notes = rows;
			at = null;
			text = '';
		} catch { toast.error('批注没能保存，请保留输入的文字再试'); }
	};
	const jump = (seconds: number) => {
		if (player) player.currentTime = Number.isFinite(player.duration) ? Math.min(seconds, player.duration) : seconds;
	};
	const toChat = async (note: Note) => {
		if (!video.chatId || !owner) return;
		try {
			// Chat.svelte restores {prompt, files, ...} from this per-account composer key.
			// Never overwrite existing text/attachments; never use a send=true handoff.
			const legacy = `chat-input-${video.chatId}`;
			const key = `${legacy}::${owner}`;
			const raw = localStorage.getItem(key);
			if (!raw && localStorage.getItem(legacy)) {
				toast.warning('原对话有旧草稿，请先打开一次原对话以保留草稿，再带入批注');
				return;
			}
			const draft = JSON.parse(raw || '{}');
			if (!draft || typeof draft !== 'object' || Array.isArray(draft)) throw new Error('invalid draft');
			const line = `视频「${video.name}」 · ${clockLabel(note.at)}（文件 ${video.fileId}）：${note.text}`;
			const previous = typeof draft.prompt === 'string' ? draft.prompt : '';
			if (!previous.split('\n').includes(line)) draft.prompt = [previous, line].filter(Boolean).join('\n\n');
			localStorage.setItem(key, JSON.stringify(draft));
			await goto(`/c/${encodeURIComponent(video.chatId)}`);
		} catch { toast.error('没能带回原对话，批注仍保存在这里'); }
	};
</script>

<section class="space-y-2 rounded-lg border border-gray-200 p-3 text-sm dark:border-gray-700" aria-label="时间码批注" data-video-notes>
	<div class="flex flex-wrap items-center justify-between gap-2">
		<span class="font-medium">时间码批注</span>
		<button type="button" class="workspace-secondary-button text-xs" disabled={!owner || at !== null} on:click={capture} data-video-note-capture>记下当前时间</button>
	</div>
	{#if at !== null}
		<label class="block">在 {clockLabel(at)} 的意见
			<textarea bind:value={text} rows="2" maxlength="1000" class="vs-well w-full p-2" data-video-note-editor></textarea>
		</label>
		<button type="button" class="workspace-secondary-button" disabled={!text.trim()} on:click={save} data-video-note-save>保存批注</button>
		<button type="button" on:click={() => { at = null; text = ''; }}>取消</button>
	{/if}
	{#each notes as note}
		<div class="flex flex-wrap items-center gap-2">
			<button type="button" class="workspace-secondary-button" on:click={() => jump(note.at)} data-video-note-jump>{clockLabel(note.at)}</button>
			<span class="min-w-0 break-words">{note.text}</span>
			{#if video.chatId}
				<button type="button" class="workspace-secondary-button" on:click={() => toChat(note)} data-video-note-chat>带入原对话草稿</button>
			{/if}
		</div>
	{/each}
	<p class="text-xs text-gray-500">{video.chatId ? '批注保存在此设备；带入草稿不会发送或重新制作。' : '这版视频没有关联对话；批注保存在此设备。'}</p>
</section>
