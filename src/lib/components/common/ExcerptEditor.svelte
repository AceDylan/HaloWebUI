<script lang="ts">
	import { createEventDispatcher, onDestroy } from 'svelte';
	import { toast } from 'svelte-sonner';
	import fileSaver from 'file-saver';
	import { createNewNote } from '$lib/apis/notes';
	import { saveWork } from '$lib/apis/personal';
	import { user } from '$lib/stores';
	import { copyToClipboard } from '$lib/utils/clipboard';
	import { markdownFileName, type Excerpt } from '$lib/utils/chat-excerpt';
	import { guardUnsavedChanges, UNSAVED_MESSAGE } from '$lib/utils/unsaved-guard';
	import Modal from './Modal.svelte';

	export let excerpt: Excerpt;
	export let close: () => void;

	const dispatch = createEventDispatcher();
	const owner = $user?.id;
	const originalTitle = excerpt.title.slice(0, 160);
	let title = originalTitle;
	let content = excerpt.content;
	let visible = true;
	let active = true;
	let busy = false;
	let error = '';
	let saved: { href: string; label: string } | null = null;
	let templateId = '';
	$: changed = !saved && (content !== excerpt.content || title !== originalTitle);
	$: valid = !!title.trim() && !!content.trim();
	$: if (!visible || owner !== $user?.id) close();
	guardUnsavedChanges(() => busy || changed);
	onDestroy(() => {
		active = false;
	});

	async function save(kind: 'note' | 'template') {
		if (busy || saved || !valid || !owner || owner !== $user?.id) return;
		busy = true;
		error = '';
		try {
			const { chatId, messageId } = excerpt;
			if (kind === 'note') {
				const note = await createNewNote(localStorage.token, {
					title: title.trim(),
					content,
					access_control: {},
					data: { excerpt: { chatId, messageId } }
				});
				if (!note?.id) throw new Error();
				saved = { href: '/workspace/notes?item=' + encodeURIComponent(note.id), label: '查看笔记' };
			} else {
				// Retry the same key after a lost response, never overwrite another template.
				templateId ||= crypto.randomUUID();
				const result = await saveWork(
					'template',
					templateId,
					{
						title: title.trim(),
						text: content,
						files: [],
						origin: chatId,
						device: window.innerWidth < 900 ? '移动设备' : '电脑'
					},
					null
				);
				if (!result?.revision) throw new Error();
				saved = { href: '/workspace/files?tab=template&entry=' + templateId, label: '查看模板' };
			}
		} catch {
			error =
				'未确认保存成功，内容已保留。请先检查' +
				(kind === 'note' ? '工作区笔记' : '任务模板') +
				'，再决定是否重试。';
		} finally {
			busy = false;
		}
	}

	async function copy() {
		const ok = await copyToClipboard(content);
		if (!active) return;
		if (ok) toast.success('已复制正文');
		else error = '复制失败，请选中正文手动复制或下载 Markdown。';
	}
</script>

<Modal bind:show={visible} dismissible={!busy && !changed}>
	<div
		class="flex max-h-[88dvh] min-w-0 flex-col gap-3 overflow-y-auto overscroll-contain p-4 text-sm text-gray-800 dark:text-gray-100"
	>
		<div class="flex items-center justify-between">
			<strong>整理摘录</strong>
			<button
				type="button"
				disabled={busy}
				on:click={() => {
					if (!changed || window.confirm(UNSAVED_MESSAGE)) close();
				}}>{saved ? '完成' : '返回'}</button
			>
		</div>
		<input
			aria-label="摘录标题"
			placeholder="摘录标题"
			maxlength="160"
			bind:value={title}
			readonly={busy || !!saved}
		/>
		<textarea
			aria-label="摘录正文"
			bind:value={content}
			readonly={busy || !!saved}
			class="min-h-32 h-[34dvh] leading-relaxed"
			dir="auto"
		></textarea>
		<p class="text-xs leading-5 opacity-75">
			{content.length} 字 · 只保留文字，不复制附件。工作区笔记仅本人和管理员可见。
		</p>
		{#if error}<p role="alert" class="text-amber-700 dark:text-amber-300">{error}</p>{/if}
		<div class="actions">
			{#if saved}
				<a
					href={saved.href}
					on:click={() => dispatch('open')}
					class="col-span-2 bg-sky-700 text-center text-white">已保存 · {saved.label} →</a
				>
			{:else}
				<button
					type="button"
					class="bg-sky-700 text-white"
					disabled={busy || !valid}
					on:click={() => save('note')}>存为工作区笔记</button
				>
				<button
					type="button"
					disabled={busy || !valid || content.length > 64000}
					on:click={() => save('template')}>存为任务模板</button
				>
			{/if}
			<button type="button" disabled={!content.trim()} on:click={copy}>复制正文</button>
			<button
				type="button"
				disabled={!content.trim()}
				on:click={() =>
					fileSaver.saveAs(
						new Blob([content], { type: 'text/markdown;charset=utf-8' }),
						markdownFileName(title)
					)}>下载 Markdown</button
			>
		</div>
		{#if busy}<p role="status">正在保存…</p>
		{:else if !saved && !valid}<p role="status">请填写标题和正文后再保存。</p>
		{:else if !saved && content.length > 64000}<p role="status">
				模板最多 64000 字，请精简正文或存为笔记。
			</p>{/if}
	</div>
</Modal>

<style>
	input,
	textarea {
		width: 100%;
		background: rgb(120 135 160 / 0.1);
		border-radius: 0.75rem;
		padding: 0.75rem;
	}
	button,
	a {
		min-height: 40px;
		border-radius: 0.75rem;
		padding: 0.5rem;
	}
	.actions {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 0.5rem;
	}
	.actions button {
		border: 1px solid rgb(120 135 160 / 0.25);
	}
	button:disabled {
		opacity: 0.5;
	}
</style>
