<script lang="ts">
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { toast } from 'svelte-sonner';
	import { v4 as uuid } from 'uuid';
	import { copyToClipboard } from '$lib/utils/clipboard';
	import {
		appendRevisionLines,
		noteTime,
		readReviewNotes,
		revisionLines,
		type VideoReviewNote as Note
	} from '$lib/utils/video-review-notes';
	import type { LibraryVideo } from '$lib/apis/video-studio';

	export let owner: string;
	export let video: LibraryVideo;
	export let player: HTMLVideoElement;
	let notes: Note[] = [];
	let selected: string[] = [];
	let editing: Note | 'new' | null = null;
	let deleting: Note | null = null;
	let at: number | undefined;
	let text = '';
	let manual = '';
	let busy = false;
	let active = false;
	const key = () =>
		`halo.videoStudio.notes.v1::${encodeURIComponent(owner)}::${encodeURIComponent(video.id)}::${encodeURIComponent(video.fileId)}`;
	const read = () => readReviewNotes(localStorage.getItem(key()));
	const showRows = (rows: Note[]) => {
		notes = rows;
		selected = selected.filter((id) => rows.some((n) => n.id === id));
		manual = '';
	};
	const load = () => {
		try {
			if (owner) showRows(read());
		} catch {
			toast.error('批注暂时无法读取，原记录未更改');
		}
	};
	onMount(() => {
		active = true;
		load();
		const updated = (event: StorageEvent) => {
			if (event.key === key() || event.key === null) load();
		};
		window.addEventListener('storage', updated);
		return () => {
			active = false;
			window.removeEventListener('storage', updated);
		};
	});
	$: ordered = [...notes].sort((a, b) => a.at - b.at);
	$: chosen = ordered.filter((n) => selected.includes(n.id));
	$: validTime =
		typeof at === 'number' &&
		Number.isFinite(at) &&
		at >= 0 &&
		(!Number.isFinite(player?.duration) || at <= player.duration);
	const choose = (ids: string[]) => {
		selected = ids;
		manual = '';
	};
	const capture = () => {
		if (!player || !Number.isFinite(player.currentTime)) return;
		at = Math.max(0, Math.floor(player.currentTime * 10) / 10);
		text = '';
		editing = 'new';
		deleting = null;
		player.pause?.();
	};
	const edit = (note: Note) => {
		at = note.at;
		text = note.text;
		editing = note;
		deleting = null;
	};
	const matches = (a: Note, b: Note) => a.id === b.id && a.at === b.at && a.text === b.text;
	// Re-read just before changing one row so another tab's unrelated edits survive.
	const change = (original: Note | null, next: Note | null) => {
		try {
			const rows = read();
			const index = original ? rows.findIndex((row) => matches(row, original)) : -1;
			if (original && index < 0) {
				showRows(rows);
				toast.warning('这条批注已在别处更改或删除，未覆盖当前记录');
				return false;
			}
			if (index < 0 && next) rows.push(next);
			else if (next) rows[index] = next;
			else rows.splice(index, 1);
			localStorage.setItem(key(), JSON.stringify(rows));
			showRows(rows);
			return true;
		} catch {
			toast.error('批注没能保存，请保留输入的文字再试');
			return false;
		}
	};
	const save = () => {
		if (!owner || !editing || !validTime || at === undefined || !text.trim()) return;
		const original = editing === 'new' ? null : editing;
		const note = {
			id: original?.id ?? uuid(),
			at: Math.floor(at * 10) / 10,
			text: text.trim().slice(0, 1000)
		};
		if (change(original, note)) {
			if (!original) choose([...selected, note.id]);
			editing = null;
			text = '';
		}
	};
	const jump = (seconds: number) => {
		if (player)
			player.currentTime = Number.isFinite(player.duration)
				? Math.min(seconds, player.duration)
				: seconds;
	};
	const toChat = async () => {
		if (busy || !video.chatId || !owner || !chosen.length) return;
		busy = true;
		let saved = false;
		try {
			const legacy = `chat-input-${video.chatId}`;
			const key = `${legacy}::${owner}`;
			const raw = localStorage.getItem(key);
			if (!raw && localStorage.getItem(legacy)) {
				toast.warning('原对话有旧草稿，请先打开一次原对话以保留草稿，再带入批注');
				return;
			}
			const draft = JSON.parse(raw ?? '{}');
			if (
				!draft ||
				typeof draft !== 'object' ||
				Array.isArray(draft) ||
				(draft.prompt != null && typeof draft.prompt !== 'string')
			)
				throw new Error('invalid draft');
			draft.prompt = appendRevisionLines(draft.prompt ?? '', revisionLines(chosen, video));
			localStorage.setItem(key, JSON.stringify(draft));
			saved = true;
			await goto(`/c/${encodeURIComponent(video.chatId)}`);
		} catch {
			if (active)
				toast.error(
					saved ? '清单已存入草稿，但未能打开原对话' : '没能写入原对话草稿，批注仍保存在这里'
				);
		} finally {
			busy = false;
		}
	};
	const copy = async () => {
		if (busy || !owner || !chosen.length) return;
		busy = true;
		const list = revisionLines(chosen, video).join('\n');
		let ok = false;
		try {
			ok = await copyToClipboard(list);
		} catch {
			/* offer manual copy below */
		}
		busy = false;
		if (!active) return;
		manual = ok ? '' : list;
		if (ok) toast.success('已复制修改清单');
		else toast.error('没能复制，请选中清单手动复制');
	};
</script>

<section class="sc-well space-y-2 text-sm" aria-label="时间码批注" data-video-notes>
	<div class="flex flex-wrap items-center justify-between gap-2">
		<span class="font-medium">时间码批注</span>
		<button
			type="button"
			class="workspace-secondary-button text-xs"
			disabled={!owner || !!editing || busy}
			on:click={capture}
			data-video-note-capture>记下当前时间</button
		>
	</div>
	{#if editing}
		<label class="block"
			>时间点（秒）
			<input
				class="vs-well w-24 p-1"
				type="number"
				min="0"
				max={Number.isFinite(player?.duration) ? player.duration : undefined}
				step="0.1"
				bind:value={at}
				data-video-note-time
			/>
		</label>
		<label class="block"
			>{validTime && at !== undefined ? `在 ${noteTime(at)} 的意见` : '修改意见'}
			<textarea
				bind:value={text}
				rows="2"
				maxlength="1000"
				class="vs-well w-full p-2"
				data-video-note-editor
			></textarea>
		</label>
		<button
			type="button"
			class="workspace-secondary-button text-xs"
			disabled={!validTime || !text.trim()}
			on:click={save}
			data-video-note-save>保存批注</button
		>
		<button
			type="button"
			on:click={() => {
				editing = null;
				text = '';
			}}>取消编辑</button
		>
	{/if}
	{#each ordered as note (note.id)}
		<div class="flex flex-wrap items-center gap-2">
			<label class="inline-flex min-h-9 min-w-9 cursor-pointer items-center justify-center">
				<input
					type="checkbox"
					aria-label={`选择 ${noteTime(note.at)}：${note.text}`}
					checked={selected.includes(note.id)}
					disabled={busy}
					on:change={(e) =>
						choose(
							e.currentTarget.checked
								? [...selected, note.id]
								: selected.filter((id) => id !== note.id)
						)}
					data-video-note-select
				/>
			</label>
			<button
				type="button"
				class="workspace-secondary-button text-xs"
				on:click={() => jump(note.at)}
				data-video-note-jump>{noteTime(note.at)}</button
			>
			<span class="min-w-0 whitespace-pre-wrap break-words">{note.text}</span>
			<button
				type="button"
				class="workspace-secondary-button text-xs"
				disabled={!!editing || busy}
				aria-label={`编辑 ${noteTime(note.at)} 的批注`}
				on:click={() => edit(note)}
				data-video-note-edit>编辑</button
			>
			{#if deleting?.id === note.id}
				<button
					type="button"
					class="workspace-secondary-button text-xs"
					on:click={() => {
						if (deleting && change(deleting, null)) deleting = null;
					}}
					data-video-note-confirm-delete>确认删除批注</button
				>
				<button type="button" on:click={() => (deleting = null)}>取消删除</button>
			{:else}
				<button
					type="button"
					class="workspace-secondary-button text-xs"
					disabled={!!editing || busy}
					aria-label={`删除 ${noteTime(note.at)} 的批注`}
					on:click={() => (deleting = note)}
					data-video-note-delete>删除</button
				>
			{/if}
		</div>
	{/each}
	{#if ordered.length}
		<div class="flex flex-wrap items-center gap-2 text-xs">
			<button
				type="button"
				class="workspace-secondary-button"
				disabled={busy}
				on:click={() => choose(chosen.length === ordered.length ? [] : ordered.map((n) => n.id))}
				data-video-note-all>{chosen.length === ordered.length ? '取消全选' : '全选'}</button
			>
			<span>已选 {chosen.length} 条</span>
			{#if video.chatId}
				<button
					type="button"
					class="workspace-secondary-button"
					disabled={!chosen.length || !!editing || busy}
					on:click={toChat}
					data-video-note-chat>将修改清单带入原对话草稿</button
				>
			{/if}
			<button
				type="button"
				class="workspace-secondary-button"
				disabled={!chosen.length || !!editing || busy}
				on:click={copy}
				data-video-note-copy>复制修改清单</button
			>
		</div>
	{/if}
	{#if manual}
		<label class="block text-xs"
			>手动复制修改清单<textarea
				readonly
				value={manual}
				rows="4"
				class="vs-well w-full p-2"
				data-video-note-manual
			></textarea></label
		>
	{/if}
	<p class="text-xs text-gray-500 dark:text-gray-400">
		{video.chatId
			? '批注保存在此设备；带入草稿不会发送或重新制作。'
			: '这版视频没有关联对话；可勾选批注复制清单，批注仍保存在此设备。'}
	</p>
</section>
