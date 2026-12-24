<script lang="ts">
	import { createEventDispatcher, onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { toast } from 'svelte-sonner';
	import { v4 as uuid } from 'uuid';
	import { copyToClipboard } from '$lib/utils/clipboard';
	import {
		appendRevisionLines,
		findingNotes,
		noteTime,
		readReviewNotes,
		revisionLines,
		type VideoReviewNote as Note
	} from '$lib/utils/video-review-notes';
	import { replyVideoTask, type LibraryVideo, type VideoTask } from '$lib/apis/video-studio';

	export let owner: string;
	export let video: LibraryVideo;
	export let player: HTMLVideoElement;
	/** The 视频工作台 task the video's chat stands for, when the workbench knows it: a finished one
	 * takes the notes as 再改一版 (nothing is looked up just for opening a video). */
	export let task: VideoTask | null = null;
	const dispatch = createEventDispatcher<{ updated: VideoTask }>();
	let notes: Note[] = [];
	let selected: string[] = [];
	let editing: Note | 'new' | null = null;
	let deleting: Note | null = null;
	let at: number | undefined;
	let text = '';
	let manual = '';
	let busy = false;
	let active = false;
	$: taskDone = !!task && !!video.chatId && task.chatId === video.chatId && task.state === 'done';
	// 自动审片 of the round this version belongs to, not added to the notes yet
	$: found =
		task?.review && task.review.fileIds.includes(video.fileId)
			? findingNotes(task.review.findings, notes, uuid)
			: [];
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
	const addFound = () => {
		if (!owner || !task?.review) return;
		try {
			const rows = read();
			const added = findingNotes(task.review.findings, rows, uuid);
			localStorage.setItem(key(), JSON.stringify([...rows, ...added]));
			showRows([...rows, ...added]);
		} catch {
			toast.error('批注没能保存，请稍后再试');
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
	// 按批注再改一版: the selected notes as the task's 成片修改意见 (a new round; nothing is drafted)
	const revise = async () => {
		if (busy || !task || !taskDone || !chosen.length) return;
		const text = revisionLines(chosen, video).join('\n');
		if (text.length > 4000) {
			toast.error('选中的批注太长，请少选几条再发');
			return;
		}
		busy = true;
		try {
			const next = await replyVideoTask(localStorage.token, task.chatId, {
				action: 'again',
				text,
				expectedRef: task.messageId,
				clientKey: uuid().replace(/-/g, '')
			});
			dispatch('updated', next);
			if (active) toast.success('已把批注交给制作者，再改一版；进度在制作任务里');
		} catch (error) {
			const detail = error && typeof error === 'object' && 'detail' in error ? (error as { detail: unknown }).detail : '';
			if (active) toast.error(typeof detail === 'string' && detail ? detail : '没能发出去，批注仍保存在这里');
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

	// Row actions stay quiet text next to the note; the bordered buttons are for the panel's own steps.
	const quiet =
		'rounded-md px-1.5 py-1 text-xs text-gray-500 transition hover:bg-gray-500/10 hover:text-gray-800 disabled:opacity-40 dark:text-gray-400 dark:hover:text-gray-100';
</script>

<section class="sc-well space-y-2 text-sm" aria-label="时间码批注" data-video-notes>
	<div class="flex flex-wrap items-center justify-between gap-2">
		<span class="font-medium">时间码批注</span>
		<span class="flex flex-wrap items-center gap-2">
			{#if found.length}
				<button
					type="button"
					class="workspace-secondary-button text-xs"
					disabled={!owner || !!editing || busy}
					title="把自动审片标出的时间点加进批注，点时间就能跳过去看"
					on:click={addFound}
					data-video-note-import>加入自动审片的 {found.length} 条</button
				>
			{/if}
			<button
				type="button"
				class="workspace-secondary-button text-xs"
				disabled={!owner || !!editing || busy}
				on:click={capture}
				data-video-note-capture>记下当前时间</button
			>
		</span>
	</div>
	{#if editing}
		<div class="space-y-2">
			<label class="flex items-center gap-2 text-xs text-gray-500 dark:text-gray-400"
				>第
				<input
					class="vs-well tm-num w-20 px-2 py-1 text-sm"
					type="number"
					min="0"
					max={Number.isFinite(player?.duration) ? player.duration : undefined}
					step="0.1"
					aria-label="时间点（秒）"
					bind:value={at}
					data-video-note-time
				/>
				秒{validTime && at !== undefined ? `（${noteTime(at)}）` : ''}
			</label>
			<textarea
				bind:value={text}
				rows="2"
				maxlength="1000"
				class="vs-well block w-full p-2"
				aria-label="修改意见"
				placeholder="这里要怎么改"
				data-video-note-editor
			></textarea>
			<div class="flex items-center gap-2">
				<button
					type="button"
					class="workspace-secondary-button text-xs"
					disabled={!validTime || !text.trim()}
					on:click={save}
					data-video-note-save>保存批注</button
				>
				<button
					type="button"
					class={quiet}
					on:click={() => {
						editing = null;
						text = '';
					}}>取消</button
				>
			</div>
		</div>
	{/if}
	{#if ordered.length}
		<ul class="space-y-1">
			{#each ordered as note (note.id)}
				<li class="flex flex-wrap items-center gap-x-2 gap-y-1">
					<label class="-ml-1.5 inline-flex size-8 shrink-0 cursor-pointer items-center justify-center">
						<input
							type="checkbox"
							class="size-3.5 rounded accent-sky-600"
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
						class="workspace-secondary-button tm-num text-xs"
						title="跳到这里"
						on:click={() => jump(note.at)}
						data-video-note-jump>{noteTime(note.at)}</button
					>
					<span class="min-w-0 flex-1 basis-40 whitespace-pre-wrap break-words">{note.text}</span>
					<span class="ml-auto flex shrink-0 items-center">
						{#if deleting?.id === note.id}
							<button
								type="button"
								class="{quiet} !text-red-600 dark:!text-red-400"
								on:click={() => {
									if (deleting && change(deleting, null)) deleting = null;
								}}
								data-video-note-confirm-delete>确认删除</button
							>
							<button type="button" class={quiet} on:click={() => (deleting = null)}>取消</button>
						{:else}
							<button
								type="button"
								class={quiet}
								disabled={!!editing || busy}
								aria-label={`编辑 ${noteTime(note.at)} 的批注`}
								on:click={() => edit(note)}
								data-video-note-edit>编辑</button
							>
							<button
								type="button"
								class={quiet}
								disabled={!!editing || busy}
								aria-label={`删除 ${noteTime(note.at)} 的批注`}
								on:click={() => (deleting = note)}
								data-video-note-delete>删除</button
							>
						{/if}
					</span>
				</li>
			{/each}
		</ul>
		<div class="flex flex-wrap items-center gap-2 text-xs">
			<button
				type="button"
				class={quiet}
				disabled={busy}
				on:click={() => choose(chosen.length === ordered.length ? [] : ordered.map((n) => n.id))}
				data-video-note-all>{chosen.length === ordered.length ? '取消全选' : '全选'}</button
			>
			<span class="text-gray-500 dark:text-gray-400">已选 {chosen.length} 条</span>
			<span class="ml-auto flex flex-wrap items-center gap-2">
				<button
					type="button"
					class="workspace-secondary-button text-xs"
					disabled={!chosen.length || !!editing || busy}
					on:click={copy}
					data-video-note-copy>复制修改清单</button
				>
				{#if video.chatId}
					<button
						type="button"
						class="workspace-secondary-button text-xs"
						disabled={!chosen.length || !!editing || busy}
						on:click={toChat}
						data-video-note-chat>带入原对话草稿</button
					>
				{/if}
				{#if taskDone}
					<button
						type="button"
						class="workspace-secondary-button text-xs"
						disabled={!chosen.length || !!editing || busy}
						title="把选中的批注作为修改意见交给制作者，在原工程上改出新的一版"
						on:click={revise}
						data-video-note-revise>按批注再改一版</button
					>
				{/if}
			</span>
		</div>
	{/if}
	{#if manual}
		<label class="block text-xs"
			>没能自动复制，请手动复制<textarea
				readonly
				value={manual}
				rows="4"
				class="vs-well mt-1 block w-full p-2"
				data-video-note-manual
			></textarea></label
		>
	{/if}
	<p class="text-xs text-gray-500 dark:text-gray-400">
		{video.chatId
			? '批注保存在此设备；带入草稿不会发送或重新制作。'
			: '这版视频没有关联对话；批注保存在此设备，可以复制清单。'}
	</p>
</section>
