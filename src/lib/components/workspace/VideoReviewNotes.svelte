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
		reviewNotesKey,
		revisionLines,
		type VideoReviewNote as Note
	} from '$lib/utils/video-review-notes';
	import { askedItems, stillWrong, type AskedItem } from '$lib/utils/video-asked';
	import { dropNote, putNote, shareNotes, type NotesWhere, type VideoNotesState } from '$lib/utils/video-notes-sync';
	import VideoAskedList from './VideoAskedList.svelte';
	import { pressedTwice, REASONS } from '$lib/utils/video-hunt';
	import { editChatDraft } from '$lib/utils/chat-draft';
	import { replyVideoTask, type LibraryVideo, type VideoTask } from '$lib/apis/video-studio';

	export let owner: string;
	export let video: LibraryVideo;
	export let player: HTMLVideoElement;
	/** The 视频工作台 task the video's chat stands for, when the workbench knows it: a finished one
	 * takes the notes as 再改一版 (nothing is looked up just for opening a video). */
	export let task: VideoTask | null = null;
	/** 自动审片's list is folded until one has looked for oneself (找茬): its points are not offered yet. */
	export let folded = false;
	const dispatch = createEventDispatcher<{ updated: VideoTask; count: { id: string; count: number } }>();
	let notes: Note[] = [];
	let selected: string[] = [];
	let editing: Note | null = null;
	let deleting: Note | null = null;
	let at: number | undefined;
	let text = '';
	let manual = '';
	let busy = false;
	let active = false;
	let where: NotesWhere = 'saving';
	let checked: VideoNotesState['checked'] = {};
	const share = shareNotes(owner, video, (state, now) => {
		where = now;
		showState(state);
	});
	$: taskDone = !!task && !!video.chatId && task.chatId === video.chatId && task.state === 'done';
	// 自动审片 of the round this version belongs to, not added to the notes yet
	$: found =
		!folded && task?.review && task.review.fileIds.includes(video.fileId)
			? findingNotes(task.review.findings, notes, uuid)
			: [];
	const key = () => reviewNotesKey(owner, video);
	const showRows = (rows: Note[]) => {
		// a list to copy by hand stays until something in it changed
		if (JSON.stringify(rows) === JSON.stringify(notes)) return;
		notes = rows;
		selected = selected.filter((id) => rows.some((n) => n.id === id));
		manual = '';
	};
	const showState = (state: VideoNotesState) => {
		dispatch('count', { id: video.id, count: state.rows.length });
		checked = state.checked;
		showRows(state.rows.map(({ id, at, text }) => ({ id, at, text })));
	};
	const load = () => {
		try {
			if (owner) showState(share.read());
		} catch {
			toast.error('批注暂时无法读取，原记录未更改');
		}
	};
	onMount(() => {
		active = true;
		load();
		if (owner) void share.sync(true);
		const updated = (event: StorageEvent) => {
			if (event.key === key() || event.key === null) load();
		};
		window.addEventListener('storage', updated);
		return () => {
			active = false;
			window.removeEventListener('storage', updated);
			share.close();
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
	// 边看边标: one press keeps the moment and the video goes on; what is wrong is said afterwards
	let flash = false;
	const capture = () => {
		if (!player || !Number.isFinite(player.currentTime)) return;
		const now = Math.max(0, Math.floor(player.currentTime * 10) / 10);
		flash = true;
		setTimeout(() => (flash = false), 260);
		if (pressedTwice(notes, now)) return;
		const note = { id: uuid(), at: now, text: '' };
		if (change(null, note)) choose([...selected, note.id]);
	};
	const onKey = (event: KeyboardEvent) => {
		if (event.key.toLowerCase() !== 'm' || event.metaKey || event.ctrlKey || event.altKey || event.repeat) return;
		if (!owner || editing || busy || (event.target as HTMLElement | null)?.closest?.('input, textarea, select')) return;
		event.preventDefault();
		capture();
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
			const now = share.read();
			if (original && !now.rows.some((row) => matches(row, original))) {
				showState(now);
				toast.warning('这条批注已在别处更改或删除，未覆盖当前记录');
				return false;
			}
			share.edit((state) => (next ? putNote(state, next) : original ? dropNote(state, original.id) : state));
			return true;
		} catch {
			toast.error('批注没能保存，请保留输入的文字再试');
			return false;
		}
	};
	const save = () => {
		if (!owner || !editing || !validTime || at === undefined || !text.trim()) return;
		const note = { id: editing.id, at: Math.floor(at * 10) / 10, text: text.trim().slice(0, 1000) };
		if (change(editing, note)) {
			editing = null;
			text = '';
		}
	};
	const addFound = () => {
		if (!owner || !task?.review) return;
		try {
			const review = task.review;
			share.edit((state) => findingNotes(review.findings, state.rows, uuid).reduce((all, note) => putNote(all, note), state));
		} catch {
			toast.error('批注没能保存，请稍后再试');
		}
	};
	// 上次让它改的: each place the last request named, held against this version
	$: asked = task?.asked?.fileIds.includes(video.fileId) ? askedItems(task.asked) : [];
	const judge = (item: AskedItem, ok: boolean) => {
		const words = stillWrong(item);
		const at = item.at ?? Math.max(0, Math.floor((player?.currentTime || 0) * 10) / 10);
		const old = notes.find((note) => note.text === words);
		let note: Note | null = null;
		try {
			share.edit((state) => {
				let next = { ...state, checked: { ...state.checked, [item.key]: { ok, t: Math.max(Date.now(), (state.checked[item.key]?.t ?? 0) + 1) } } };
				if (ok && old) next = dropNote(next, old.id);
				else if (!ok && !old) next = putNote(next, (note = { id: uuid(), at, text: words }));
				return next;
			});
		} catch {
			toast.error('没能存上，再点一次');
			return;
		}
		if (note) choose([...selected, (note as Note).id]);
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
			const done = editChatDraft(video.chatId, owner, (prompt) => appendRevisionLines(prompt, revisionLines(chosen, video)));
			if (done === 'old') {
				toast.warning('原对话有旧草稿，请先打开一次原对话以保留草稿，再带入批注');
				return;
			}
			if (done === 'failed') throw new Error('invalid draft');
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

<svelte:window on:keydown={onKey} />

{#if asked.length}
	<VideoAskedList items={asked} {checked} {busy} on:jump={(event) => jump(event.detail)} on:judge={(event) => judge(event.detail.item, event.detail.ok)} />
{/if}
<section class="sc-well space-y-2 text-sm" aria-label="时间码批注" data-video-notes={where}>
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
		</span>
	</div>
	<button
		type="button"
		class="vn-press"
		class:is-hit={flash}
		title="记下现在的时间，视频不停（键盘 M）"
		disabled={!owner || !!editing || busy}
		on:click={capture}
		data-video-note-capture>这里不对</button
	>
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
					{#if note.text}
						<span class="min-w-0 flex-1 basis-40 whitespace-pre-wrap break-words">{note.text}</span>
					{:else}
						<span class="flex min-w-0 flex-1 basis-56 flex-wrap gap-1.5" data-video-note-why>
							{#each REASONS as reason (reason.key)}
								<button type="button" class="sc-opt min-h-9" disabled={busy} on:click={() => change(note, { ...note, text: reason.label })}>{reason.label}</button>
							{/each}
						</span>
					{/if}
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
		{where === 'offline'
			? '现在连不上，批注先留在这台设备，连上后会自动存到账号。'
			: where === 'here'
				? '批注保存在此设备。'
				: '批注跟着账号走，别的设备打开也能看到。'}{video.chatId ? '带入草稿不会发送或重新制作。' : '这版视频没有关联对话，可以复制清单。'}
	</p>
</section>

<style>
	.vn-press {
		width: 100%;
		min-height: 48px;
		border-radius: 14px;
		box-shadow: inset 0 0 0 1px var(--surface-border-strong);
		background: var(--surface-base);
		font-size: 15px;
		font-weight: 650;
		touch-action: manipulation;
	}
	:global(.dark) .vn-press {
		background: var(--surface-raised);
	}
	.vn-press.is-hit {
		background: rgb(2 132 199 / 0.22);
	}
	.vn-press:disabled {
		opacity: 0.5;
	}
</style>
