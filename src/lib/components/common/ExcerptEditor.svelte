<script lang="ts">
	import { createEventDispatcher, onDestroy } from 'svelte';
	import { toast } from 'svelte-sonner';
	import fileSaver from 'file-saver';
	import { createNewNote } from '$lib/apis/notes';
	import {
		createNewPrompt,
		getPromptByCommand,
		getPrompts,
		updatePromptById,
		type PromptRecord
	} from '$lib/apis/prompts';
	import { prompts, user } from '$lib/stores';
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
	let templateCmd = '';
	$: canManagePrompts =
		$user?.role === 'admin' ||
		Boolean(($user?.permissions?.workspace as { prompts?: boolean } | undefined)?.prompts);
	$: changed = !saved && (content !== excerpt.content || title !== originalTitle);
	$: valid = !!title.trim() && !!content.trim();
	$: if (!visible || owner !== $user?.id) close();
	guardUnsavedChanges(() => busy || changed);
	onDestroy(() => {
		active = false;
	});

	async function save(kind: 'note' | 'prompt') {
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
				// Retry the same command after a lost response, never create duplicates or overwrite another user's prompt.
				templateCmd ||= 'tpl-' + crypto.randomUUID().replace(/-/g, '').slice(0, 8);
				const payload = {
					name: title.trim(),
					command: templateCmd,
					content,
					access_control: {},
					data: { source: { chat_id: chatId, message_id: messageId } }
				};
				let created: PromptRecord | null = null;
				try {
					created = await createNewPrompt(localStorage.token, payload);
				} catch {
					created = null;
				}
				if (!created?.id) {
					const existing = await getPromptByCommand(localStorage.token, templateCmd).catch(
						() => null
					);
					if (existing?.id && existing.user_id === owner) {
						if (existing.name !== payload.name || existing.content !== payload.content) {
							const updated = await updatePromptById(
								localStorage.token,
								existing.id,
								payload
							).catch(() => null);
							created = updated?.id ? updated : existing;
						} else {
							created = existing;
						}
					}
				}
				if (!created?.id) throw new Error();
				void getPrompts(localStorage.token)
					.then((list) => {
						if (Array.isArray(list)) prompts.set(list);
					})
					.catch(() => {});
				saved = canManagePrompts
					? {
							href: '/workspace/prompts/edit?id=' + encodeURIComponent(created.id),
							label: '查看提示词'
						}
					: { href: '', label: '已保存，可在输入框点「提示词」使用' };
			}
		} catch {
			error =
				'未确认保存成功，内容已保留。请先检查' +
				(kind === 'note' ? '工作区笔记' : '提示词') +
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
				class="workspace-chip"
				disabled={busy}
				on:click={() => {
					if (!changed || window.confirm(UNSAVED_MESSAGE)) close();
				}}>{saved ? '完成' : '返回'}</button
			>
		</div>
		<input
			class="workspace-field w-full"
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
			class="workspace-field w-full min-h-32 h-[34dvh] leading-relaxed"
			dir="auto"
		></textarea>
		<p class="text-xs leading-5 opacity-75">
			{content.length} 字 · 只保留文字，不复制附件。工作区笔记和个人提示词仅本人和管理员可见。
		</p>
		{#if error}<p role="alert" class="text-amber-700 dark:text-amber-300">{error}</p>{/if}
		<div class="actions">
			{#if saved}
				{#if saved.href}
					<a
						href={saved.href}
						on:click={() => dispatch('open')}
						class="workspace-primary-button col-span-2">已保存 · {saved.label} →</a
					>
				{:else}
					<p role="status" class="workspace-chip col-span-2 justify-center text-center">
						{saved.label}
					</p>
				{/if}
			{:else}
				<button
					type="button"
					class="workspace-primary-button"
					disabled={busy || !valid}
					on:click={() => save('note')}>存为工作区笔记</button
				>
				<button
					type="button"
					class="workspace-secondary-button"
					disabled={busy || !valid || content.length > 64000}
					on:click={() => save('prompt')}>存为提示词</button
				>
			{/if}
			<button
				type="button"
				class="workspace-secondary-button"
				disabled={!content.trim()}
				on:click={copy}>复制正文</button
			>
			<button
				type="button"
				class="workspace-secondary-button"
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
				提示词最多 64000 字，请精简正文或存为笔记。
			</p>{/if}
	</div>
</Modal>

<style>
	.actions {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 0.5rem;
	}
</style>
